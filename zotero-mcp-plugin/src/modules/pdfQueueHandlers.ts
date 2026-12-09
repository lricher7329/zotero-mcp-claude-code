/**
 * MCP tool handlers for the PDF queue (see pdfQueue.ts).
 *
 *   list_items_missing_pdf  read   -- which items have no PDF attached
 *   request_pdf             write  -- ask the browser connector to fetch one
 *   pdf_queue_status        read   -- what happened to earlier requests
 */

import {
  BatchLimitError,
  ItemNotFoundError,
  WriteDisabledError,
  isScopeEnabled,
} from "./writeHandlers";
import {
  PdfQueueCandidate,
  PdfQueueStatus,
  extractDOI,
  getPdfQueue,
} from "./pdfQueue";

import { describeHold } from "./pdfQueueHold";
import { itemPMID } from "./libraryLookup";

declare const Zotero: any;

const ZOTERO_KEY_RE = /^[A-Z0-9]{8}$/;
const REQUEST_LIMIT = 100;
const LIST_DEFAULT_LIMIT = 50;
const LIST_MAX_LIMIT = 200;
const PDF_CONTENT_TYPE = "application/pdf";

function resolveRegularItem(itemKey: string): any {
  if (typeof itemKey !== "string" || !ZOTERO_KEY_RE.test(itemKey)) {
    throw new Error("Invalid itemKey format (expected 8-char A-Z/0-9)");
  }
  const item = Zotero.Items.getByLibraryAndKey(
    Zotero.Libraries.userLibraryID,
    itemKey,
  );
  if (!item) throw new ItemNotFoundError(itemKey);
  return item;
}

/** The key of the item's first PDF attachment that isn't in the trash, or null. */
export function itemPDFKey(item: any): string | null {
  const ids: number[] = item.getAttachments?.() || [];
  for (const id of ids) {
    const att = Zotero.Items.get(id);
    if (att && !att.deleted && att.attachmentContentType === PDF_CONTENT_TYPE) {
      return att.key || null;
    }
  }
  return null;
}

/** True if the item has a PDF attachment that isn't in the trash. */
export function itemHasPDF(item: any): boolean {
  const ids: number[] = item.getAttachments?.() || [];
  return ids.some((id) => {
    const att = Zotero.Items.get(id);
    return (
      att && !att.deleted && att.attachmentContentType === PDF_CONTENT_TYPE
    );
  });
}

export function candidateFromItem(item: any): PdfQueueCandidate {
  const extra = item.getField("extra");
  return {
    itemKey: item.key,
    title: String(item.getField("title") || "").slice(0, 300),
    doi: extractDOI(item.getField("DOI"), extra),
    pmid: itemPMID(item),
    url: item.getField("url") || null,
  };
}

/**
 * @param options.priority - Set only for a request a person made from the
 *   browser. The request_pdf tool never sets it, so an agent can't put its
 *   own requests ahead of the user's.
 */
export async function handleRequestPdf(
  args: any,
  options: { priority?: boolean } = {},
): Promise<any> {
  if (!isScopeEnabled("import")) throw new WriteDisabledError("import");
  const itemKeys: unknown =
    args?.itemKeys ?? (args?.itemKey ? [args.itemKey] : null);
  if (!Array.isArray(itemKeys) || itemKeys.length === 0) {
    throw new Error("itemKeys must be a non-empty array of item keys");
  }
  if (itemKeys.length > REQUEST_LIMIT) throw new BatchLimitError(REQUEST_LIMIT);

  const queue = getPdfQueue();
  const results: Array<Record<string, any>> = [];
  for (const itemKey of itemKeys) {
    try {
      const item = resolveRegularItem(itemKey);
      if (!item.isRegularItem()) {
        results.push({
          itemKey,
          outcome: "refused",
          reason: "not_a_regular_item",
        });
        continue;
      }
      if (itemHasPDF(item)) {
        results.push({
          itemKey,
          outcome: "refused",
          reason: "already_has_pdf",
        });
        continue;
      }
      const candidate = candidateFromItem(item);
      if (!candidate.doi) {
        results.push({
          itemKey,
          outcome: "refused",
          reason: "no_doi",
          pmid: candidate.pmid,
          hint: "Add the DOI to the item, then request again.",
        });
        continue;
      }
      results.push({
        itemKey,
        outcome: await queue.enqueue(candidate, {
          priority: options.priority === true,
        }),
      });
    } catch (e: any) {
      if (e?.name === "PdfQueueFullError") throw e;
      results.push({
        itemKey,
        outcome: "error",
        reason: e?.message || String(e),
      });
    }
  }

  const accepted = results.filter((r) =>
    ["queued", "requeued", "already_queued"].includes(r.outcome),
  ).length;
  // Said here too, so a caller learns at once that nothing will arrive
  // until the user has acted
  const hold = accepted > 0 ? describeHold() : null;
  return {
    success: true,
    action: "request_pdf",
    accepted,
    refused: results.length - accepted,
    results,
    ...(hold ? { hold } : {}),
    note:
      "Queued items are fetched by the browser extension through the library proxy, " +
      "about one a minute while the browser is open and signed in. " +
      "Check progress with pdf_queue_status.",
    timestamp: new Date().toISOString(),
  };
}

export async function handleListItemsMissingPdf(args: any): Promise<any> {
  const limit = Math.min(
    Math.max(parseInt(args?.limit, 10) || LIST_DEFAULT_LIMIT, 1),
    LIST_MAX_LIMIT,
  );
  const offset = Math.max(parseInt(args?.offset, 10) || 0, 0);
  const libraryID = Zotero.Libraries.userLibraryID;

  const s = new Zotero.Search();
  s.libraryID = libraryID;
  s.addCondition("itemType", "isNot", "attachment");
  s.addCondition("itemType", "isNot", "note");
  s.addCondition("itemType", "isNot", "annotation");
  s.addCondition("deleted", "false");
  if (args?.collectionKey) {
    if (!ZOTERO_KEY_RE.test(args.collectionKey)) {
      throw new Error("Invalid collectionKey format (expected 8-char A-Z/0-9)");
    }
    s.addCondition("collection", "is", args.collectionKey);
  }
  if (args?.tag) s.addCondition("tag", "is", String(args.tag));
  if (args?.addedSince) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.addedSince)) {
      throw new Error("addedSince must be a date in YYYY-MM-DD form");
    }
    s.addCondition("dateAdded", "isAfter", args.addedSince);
  }
  const ids: number[] = await s.search();
  const items: any[] = await Zotero.Items.getAsync(ids);

  const missing = items
    .filter((item) => item.isRegularItem() && !itemHasPDF(item))
    .sort((a, b) => String(b.dateAdded).localeCompare(String(a.dateAdded)));
  const withDOI = missing.filter(
    (item) => extractDOI(item.getField("DOI"), item.getField("extra")) !== null,
  ).length;

  const queued = new Map(
    (await getPdfQueue().list()).map((e) => [e.itemKey, e.status]),
  );
  const page = missing.slice(offset, offset + limit).map((item) => {
    const c = candidateFromItem(item);
    return {
      itemKey: c.itemKey,
      title: c.title,
      itemType: Zotero.ItemTypes.getName(item.itemTypeID),
      date: item.getField("date") || null,
      doi: c.doi,
      pmid: c.pmid,
      dateAdded: item.dateAdded,
      queueStatus: queued.get(c.itemKey) || null,
    };
  });

  return {
    total: missing.length,
    totalWithDOI: withDOI,
    returned: page.length,
    offset,
    hasMore: offset + page.length < missing.length,
    items: page,
  };
}

export async function handlePdfQueueStatus(args: any): Promise<any> {
  const status: PdfQueueStatus | undefined = args?.status;
  if (status && !["queued", "fetching", "done", "failed"].includes(status)) {
    throw new Error("status must be one of: queued, fetching, done, failed");
  }
  const queue = getPdfQueue();
  const itemKeys = Array.isArray(args?.itemKeys) ? args.itemKeys : undefined;
  const counts = await queue.counts();
  // What the browser extension says is holding the whole queue, if anything
  const described = describeHold();
  const hold = described ? { hold: described } : {};
  // With no filter the whole queue can be hundreds of entries, so the
  // default answer is the counts alone
  if (!status && !itemKeys && args?.detail !== true) {
    return {
      counts,
      ...hold,
      note: "Counts only. Pass itemKeys or status for entries, or detail: true for the most recent ones.",
    };
  }
  const rawLimit = Number(args?.limit);
  const limit = Math.max(
    1,
    Math.min(Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50, 200),
  );
  const entries = await queue.list({ status, itemKeys });
  return {
    counts,
    ...hold,
    matched: entries.length,
    returned: Math.min(entries.length, limit),
    entries: entries
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit),
  };
}
