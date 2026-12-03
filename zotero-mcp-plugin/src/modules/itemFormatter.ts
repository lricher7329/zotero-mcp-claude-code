declare let ztoolkit: ZToolkit;
declare const IOUtils: any;

/**
 * Sentinel passed in `fields` to mean "every field this item type defines,
 * plus item-level metadata (extra, dateAdded, dateModified, etc.)". The MCP
 * `complete` mode uses this so /get_item_details actually returns a complete
 * record, instead of silently filtering down to a hardcoded default list.
 */
export const ALL_FIELDS_SENTINEL = "__zmcp_all_fields__";

/**
 * Parse PMID, PMCID, and citation key identifiers out of a Zotero `extra`
 * field. Zotero stores these (and other identifiers) as free-form lines in
 * `extra` by convention — PubMed/PMC and Better BibTeX both look there.
 * Surfacing them as structured top-level fields keeps every consumer from
 * re-implementing the same regex set, and matches the literature-search
 * development plan §6.2 invariant.
 *
 * Naming follows the existing Zotero formatter pattern: ALL-CAPS for
 * established acronyms (PMID, PMCID — same shape as DOI, ISBN, URL) and
 * camelCase for multi-word non-acronyms (citationKey — same shape as
 * abstractNote, dateAdded; also matches Better BibTeX's own field name).
 *
 * PMCID is normalized to always carry the `PMC` prefix so callers don't
 * have to handle the bare-digit form Zotero permits in `extra`.
 */
export function parseExtraIdentifiers(extra: string | null | undefined): {
  PMID?: string;
  PMCID?: string;
  citationKey?: string;
} {
  if (!extra) return {};
  const result: { PMID?: string; PMCID?: string; citationKey?: string } = {};

  const pmid = extra.match(/(?:^|\n)\s*(?:PMID|PubMed\s*ID)\s*:?\s*(\d+)/i);
  if (pmid) result.PMID = pmid[1];

  const pmcid = extra.match(/(?:^|\n)\s*PMCID\s*:?\s*(PMC)?(\d+)/i);
  if (pmcid) result.PMCID = `PMC${pmcid[2]}`;

  const ck = extra.match(/(?:^|\n)\s*Citation\s*Key\s*:?\s*(\S+)/i);
  if (ck) result.citationKey = ck[1];

  return result;
}

/**
 * Strip HTML tags and decode common entities from a note. Notes are stored
 * as HTML in Zotero; for LLM consumers, plain text is more useful and
 * matches what get_content returns (so the two surfaces stay consistent).
 */
function htmlToPlainText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Formats a single Zotero item into a brief JSON object for search results.
 * @param item The Zotero.Item object to format.
 * @returns A JSON object with essential item details.
 */
export function formatItemBrief(item: Zotero.Item): Record<string, any> {
  // Child results (resultLevel attachment/note/annotation) describe the child
  // and point at the top-level item they belong to.
  const top = item.isTopLevelItem() ? null : item.topLevelItem;

  if (item.isAnnotation()) {
    return {
      key: item.key,
      itemType: "annotation",
      title: top?.getDisplayTitle() || "No Title",
      annotationType: item.annotationType,
      text: item.annotationText || "",
      comment: item.annotationComment || "",
      color: item.annotationColor || "",
      pageLabel: item.annotationPageLabel || "",
      attachmentKey: item.parentItem?.key || "",
      parentItemKey: top?.key || "",
      creators: "",
      date: "",
    };
  }

  const brief: Record<string, any> = {
    key: item.key,
    itemType: item.itemType,
    title: item.isNote()
      ? item.getNoteTitle() || "Untitled Note"
      : item.getField("title") || "No Title",
    creators: item
      .getCreators()
      .map((c) => `${c.firstName || ""} ${c.lastName || ""}`.trim())
      .join(", "),
    date: item.getField("date")?.match(/\d{4}/)?.[0] || "", // Extract year
  };
  if (top) {
    brief.parentItemKey = top.key;
    brief.parentTitle = top.getDisplayTitle();
  }
  return brief;
}

/**
 * Formats a single Zotero item into a detailed JSON object.
 * @param item The Zotero.Item object to format.
 * @param fields Optional array of fields to include in the output.
 * @returns A JSON object representing the item.
 */
export async function formatItem(
  item: Zotero.Item,
  fields?: string[],
): Promise<Record<string, any>> {
  let fieldsToExport: string[];

  // Special "complete" mode: enumerate every field this item type defines.
  // Without this, get_item_details mode=complete fell back to the hardcoded
  // default list and silently dropped half the record.
  const wantAllFields =
    Array.isArray(fields) &&
    fields.length === 1 &&
    fields[0] === ALL_FIELDS_SENTINEL;

  if (wantAllFields) {
    const baseAlwaysIncluded = [
      "title",
      "creators",
      "date",
      "itemType",
      "abstractNote",
      "extra",
      "tags",
      "notes",
      "attachments",
      "collections",
      "dateAdded",
      "dateModified",
      "accessDate",
    ];
    const dynamic: string[] = [];
    try {
      const ItemFields: any = (Zotero as any).ItemFields;
      const fieldIDs = ItemFields.getItemTypeFields(item.itemTypeID);
      for (const id of fieldIDs) {
        const name = ItemFields.getName(id);
        if (name && !baseAlwaysIncluded.includes(name)) {
          dynamic.push(name);
        }
      }
    } catch (e) {
      ztoolkit.log(
        `[ItemFormatter] Could not enumerate item type fields: ${e}`,
        "warn",
      );
    }
    fieldsToExport = [...baseAlwaysIncluded, ...dynamic];
  } else if (fields) {
    fieldsToExport = fields;
  } else {
    fieldsToExport = [
      "title",
      "creators",
      "date",
      "itemType",
      "publicationTitle",
      "volume",
      "issue",
      "pages",
      "DOI",
      "url",
      "abstractNote",
      // Zotero stores PMID, PMCID, citation key, and other identifiers in
      // `extra` by convention — surfacing them is essential for reference
      // matching against PubMed/identifier-based workflows.
      "extra",
      "tags",
      "notes",
      "attachments",
    ];
  }
  const formattedItem: Record<string, any> = {
    key: item.key,
    itemType: item.itemType,
    zoteroUrl: `zotero://select/library/items/${item.key}`,
  };

  // Safe string getter function - consistent with other modules
  function safeGetString(value: any): string {
    if (value === null || value === undefined) return "";
    return String(value);
  }

  for (const field of fieldsToExport) {
    try {
      switch (field) {
        case "attachments":
          try {
            const attachmentIds = item.getAttachments(false);
            const attachments = Zotero.Items.get(attachmentIds);
            const processedAttachments = [];

            for (const attachment of attachments) {
              try {
                if (!attachment || !attachment.isAttachment()) {
                  continue;
                }

                // Safely get individual fields
                const attachmentData: any = {
                  key: attachment.key || "",
                  linkMode: attachment.attachmentLinkMode || 0,
                  hasFulltext: false,
                  size: 0,
                };

                // Safely process each field
                try {
                  attachmentData.title = safeGetString(
                    attachment.getField("title"),
                  );
                } catch (e) {
                  attachmentData.title = "";
                  ztoolkit.log(
                    `[ItemFormatter] Error getting attachment title: ${e}`,
                    "error",
                  );
                }

                try {
                  attachmentData.path = safeGetString(attachment.getFilePath());
                } catch (e) {
                  attachmentData.path = "";
                  ztoolkit.log(
                    `[ItemFormatter] Error getting attachment path: ${e}`,
                    "error",
                  );
                }

                try {
                  attachmentData.contentType = safeGetString(
                    attachment.attachmentContentType,
                  );
                } catch (e) {
                  attachmentData.contentType = "";
                  ztoolkit.log(
                    `[ItemFormatter] Error getting attachment contentType: ${e}`,
                    "error",
                  );
                }

                try {
                  attachmentData.filename = safeGetString(
                    attachment.attachmentFilename,
                  );
                } catch (e) {
                  attachmentData.filename = "";
                  ztoolkit.log(
                    `[ItemFormatter] Error getting attachment filename: ${e}`,
                    "error",
                  );
                }

                try {
                  attachmentData.url = safeGetString(
                    attachment.getField("url"),
                  );
                } catch (e) {
                  attachmentData.url = "";
                  ztoolkit.log(
                    `[ItemFormatter] Error getting attachment url: ${e}`,
                    "error",
                  );
                }

                try {
                  attachmentData.hasFulltext = hasExtractableText(attachment);
                } catch (e) {
                  ztoolkit.log(
                    `[ItemFormatter] Error checking extractable text: ${e}`,
                    "error",
                  );
                }

                try {
                  attachmentData.size = await getAttachmentSize(attachment);
                } catch (e) {
                  ztoolkit.log(
                    `[ItemFormatter] Error getting attachment size: ${e}`,
                    "error",
                  );
                }

                // Only add valid attachments
                if (attachmentData.key) {
                  processedAttachments.push(attachmentData);
                }
              } catch (e) {
                ztoolkit.log(
                  `[ItemFormatter] Error processing attachment: ${e}`,
                  "error",
                );
                // Continue to next attachment, don't let one attachment error affect the whole flow
                continue;
              }
            }

            formattedItem[field] = processedAttachments;
          } catch (e) {
            ztoolkit.log(
              `[ItemFormatter] Error getting attachments: ${e}`,
              "error",
            );
            formattedItem[field] = [];
          }
          break;
        case "creators":
          try {
            formattedItem[field] = item.getCreators().map((creator) => ({
              firstName: safeGetString(creator.firstName),
              lastName: safeGetString(creator.lastName),
              creatorType:
                safeGetString(
                  Zotero.CreatorTypes.getName(creator.creatorTypeID),
                ) || "unknown",
            }));
          } catch (e) {
            ztoolkit.log(
              `[ItemFormatter] Error getting creators: ${e}`,
              "error",
            );
            formattedItem[field] = [];
          }
          break;
        case "tags":
          try {
            formattedItem[field] = item
              .getTags()
              .map((tag) => safeGetString(tag.tag));
          } catch (e) {
            ztoolkit.log(`[ItemFormatter] Error getting tags: ${e}`, "error");
            formattedItem[field] = [];
          }
          break;
        case "notes":
          try {
            formattedItem[field] = item
              .getNotes(false)
              .map((noteId: number) => {
                try {
                  const note = Zotero.Items.get(noteId);
                  // Convert HTML notes to plain text so this surface matches
                  // get_content (which already returns plain text) instead of
                  // returning two different shapes for the same field.
                  return note
                    ? htmlToPlainText(safeGetString(note.getNote()))
                    : "";
                } catch (e) {
                  ztoolkit.log(
                    `[ItemFormatter] Error getting note ${noteId}: ${e}`,
                    "error",
                  );
                  return "";
                }
              })
              .filter((note) => note);
          } catch (e) {
            ztoolkit.log(`[ItemFormatter] Error getting notes: ${e}`, "error");
            formattedItem[field] = [];
          }
          break;
        case "collections":
          try {
            const collectionIDs = item.getCollections();
            formattedItem[field] = collectionIDs
              .map((cid: number) => {
                try {
                  const c = Zotero.Collections.get(cid);
                  if (!c) return null;
                  return {
                    key: safeGetString((c as any).key),
                    name: safeGetString((c as any).name),
                  };
                } catch {
                  return null;
                }
              })
              .filter(Boolean);
          } catch (e) {
            ztoolkit.log(
              `[ItemFormatter] Error getting collections: ${e}`,
              "error",
            );
            formattedItem[field] = [];
          }
          break;
        case "dateAdded":
        case "dateModified":
          // These two are direct properties on the Zotero.Item, not
          // accessible via getField. accessDate IS a regular field, so it
          // falls through to the default branch.
          try {
            formattedItem[field] = safeGetString((item as any)[field]);
          } catch {
            formattedItem[field] = "";
          }
          break;
        case "date":
          try {
            formattedItem[field] = safeGetString(item.getField("date"));
          } catch (e) {
            ztoolkit.log(`[ItemFormatter] Error getting date: ${e}`, "error");
            formattedItem[field] = "";
          }
          break;
        default:
          try {
            const value = item.getField(field);
            formattedItem[field] = safeGetString(value);
          } catch (e) {
            // Field doesn't exist or can't be accessed, skip silently
            formattedItem[field] = "";
          }
          break;
      }
    } catch (e) {
      ztoolkit.log(
        `[ItemFormatter] Error processing field ${field}: ${e}`,
        "error",
      );
      formattedItem[field] = null;
    }
  }

  // Synthesize structured identifiers from `extra`. PMID/PMCID/citationKey
  // are stored in `extra` per Zotero/BBT convention; surfacing them as
  // top-level fields lets consumers match by identifier without
  // re-implementing the same regex set. The raw `extra` field is left
  // untouched, so anything already parsing it directly still works.
  try {
    const extraText = String(item.getField("extra") || "");
    if (extraText) {
      const ids = parseExtraIdentifiers(extraText);
      if (ids.PMID) formattedItem.PMID = ids.PMID;
      if (ids.PMCID) formattedItem.PMCID = ids.PMCID;
      if (ids.citationKey) formattedItem.citationKey = ids.citationKey;
    }
    // Zotero's own citationKey field (Better BibTeX fills it) wins over Extra
    let nativeKey = "";
    try {
      nativeKey = String(item.getField("citationKey") || "").trim();
    } catch {
      // No such field in this Zotero version
    }
    if (nativeKey) formattedItem.citationKey = nativeKey;
  } catch (e) {
    ztoolkit.log(
      `[ItemFormatter] Error parsing extra identifiers: ${e}`,
      "warn",
    );
  }

  return formattedItem;
}

/**
 * Check if an attachment has extractable text content
 */
function hasExtractableText(attachment: Zotero.Item): boolean {
  try {
    if (!attachment.isAttachment()) return false;

    const contentType = attachment.attachmentContentType || "";
    const path = attachment.getFilePath() || "";

    // Check for PDF files
    if (contentType.includes("pdf") || path.toLowerCase().endsWith(".pdf")) {
      return true;
    }

    // Check for text files
    if (
      contentType.includes("text") ||
      [".txt", ".md", ".html", ".htm", ".xml"].some((ext) =>
        path.toLowerCase().endsWith(ext),
      )
    ) {
      return true;
    }

    return false;
  } catch (error) {
    ztoolkit.log(
      `[ItemFormatter] Error checking extractable text: ${error}`,
      "error",
    );
    return false;
  }
}

/**
 * Get attachment file size
 */
async function getAttachmentSize(attachment: Zotero.Item): Promise<number> {
  try {
    if (!attachment.isAttachment()) return 0;

    const path = attachment.getFilePath();
    if (!path) return 0;

    // Try to get file size using IOUtils (OS.File was removed from newer
    // Gecko runtimes, e.g. Zotero 10 / Firefox 140)
    if (typeof IOUtils !== "undefined" && IOUtils.stat) {
      try {
        const stat = await IOUtils.stat(path);
        return stat.size || 0;
      } catch (e) {
        ztoolkit.log(`[ItemFormatter] IOUtils.stat failed: ${e}`, "error");
      }
    }

    // Fallback: try to use nsIFile
    try {
      const file = (Components.classes as any)[
        "@mozilla.org/file/local;1"
      ].createInstance(Components.interfaces.nsIFile);
      file.initWithPath(path);
      if (file.exists()) {
        return file.fileSize || 0;
      }
    } catch (e) {
      ztoolkit.log(`[ItemFormatter] nsIFile method failed: ${e}`, "error");
    }

    return 0;
  } catch (error) {
    ztoolkit.log(
      `[ItemFormatter] Error getting attachment size: ${error}`,
      "error",
    );
    return 0;
  }
}

/**
 * Formats an array of Zotero items into an array of JSON objects.
 * @param items An array of Zotero.Item objects to format.
 * @param fields Optional array of fields to include in the output for each item.
 * @returns An array of JSON objects representing the items.
 */
export async function formatItems(
  items: Zotero.Item[],
  fields?: string[],
): Promise<Array<Record<string, any>>> {
  ztoolkit.log(
    `[ItemFormatter] formatItems called with ${items.length} items, fields: ${fields?.join(", ") || "default"}`,
  );

  try {
    const results = await Promise.all(
      items.map(async (item, index) => {
        try {
          ztoolkit.log(
            `[ItemFormatter] Processing item ${index + 1}/${items.length}: ${item.key} (${item.getField("title") || "No title"})`,
          );
          const formatted = await formatItem(item, fields);
          ztoolkit.log(
            `[ItemFormatter] Successfully formatted item ${item.key}`,
          );
          return formatted;
        } catch (error) {
          ztoolkit.log(
            `[ItemFormatter] Error formatting item ${item.key}: ${error}`,
            "error",
          );
          // Return basic info instead of skipping
          return {
            key: item.key || "",
            title: "Error formatting item",
            error: true,
            errorMessage:
              error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );

    ztoolkit.log(
      `[ItemFormatter] formatItems completed: ${results.length} items formatted`,
    );
    return results;
  } catch (error) {
    ztoolkit.log(
      `[ItemFormatter] Fatal error in formatItems: ${error}`,
      "error",
    );
    throw error;
  }
}
