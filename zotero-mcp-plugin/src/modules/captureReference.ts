/**
 * capture_reference: one call from an identifier to a library item with its
 * PDF on the way.
 *
 *   identifier (DOI, PMID, arXiv ID, ISBN)
 *     -> already in the library?  use that item
 *     -> otherwise look it up with Zotero's own translators and save it
 *     -> queue the full-text PDF (see pdfQueue.ts)
 *
 * The metadata comes from Zotero's lookup (the same one behind "Add Item by
 * Identifier"), not from the caller, so an agent can't invent a citation.
 */

import { WriteDisabledError, isScopeEnabled } from "./writeHandlers";
import { extractDOI, extractPMID, getPdfQueue } from "./pdfQueue";
import { candidateFromItem, itemHasPDF } from "./pdfQueueHandlers";

declare const Zotero: any;

export type ParsedIdentifier =
  | { type: "DOI"; value: string }
  | { type: "PMID"; value: string }
  | { type: "arXiv"; value: string }
  | { type: "ISBN"; value: string };

const ZOTERO_KEY_RE = /^[A-Z0-9]{8}$/;
const LOOKUP_TIMEOUT_MS = 45 * 1000;
const MAX_TAGS = 20;

/**
 * Work out what kind of identifier a string is. Pure, so it can be tested
 * without Zotero. Returns null when the text isn't one identifier we know.
 */
export function parseIdentifier(input: unknown): ParsedIdentifier | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text || text.length > 300) return null;

  // DOI, bare or as a doi.org URL or "doi:" label
  const doi = extractDOI(text, null);
  if (doi) return { type: "DOI", value: doi };

  // PubMed: URL, "PMID: 123" label, or bare digits
  let m = text.match(
    /^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{1,9})\/?(?:[?#].*)?$/i,
  );
  if (!m) m = text.match(/^pmid:?\s*(\d{1,9})$/i);
  if (!m) m = text.match(/^(\d{1,9})$/);
  if (m) return { type: "PMID", value: m[1] };

  // arXiv: URL, "arXiv:" label, or a bare new-style ID
  m = text.match(
    /^(?:https?:\/\/arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)([a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?$/i,
  );
  if (!m) m = text.match(/^(\d{4}\.\d{4,5})(?:v\d+)?$/);
  if (m) return { type: "arXiv", value: m[1] };

  // ISBN-10 or ISBN-13, with or without hyphens, spaces or an "ISBN" label
  const isbn = text.replace(/^isbn(?:-1[03])?:?\s*/i, "").replace(/[\s-]/g, "");
  if (/^(?:\d{9}[\dXx]|97[89]\d{10})$/.test(isbn)) {
    return { type: "ISBN", value: isbn.toUpperCase() };
  }
  return null;
}

/** The identifier in the shape Zotero.Translate.Search expects. */
export function toTranslateIdentifier(
  id: ParsedIdentifier,
): Record<string, string> {
  return { [id.type]: id.value };
}

function resolveCollectionID(collectionKey: unknown): number {
  if (typeof collectionKey !== "string" || !ZOTERO_KEY_RE.test(collectionKey)) {
    throw new Error("Invalid collectionKey format (expected 8-char A-Z/0-9)");
  }
  const collection = Zotero.Collections.getByLibraryAndKey(
    Zotero.Libraries.userLibraryID,
    collectionKey,
  );
  if (!collection) throw new Error(`Collection not found: ${collectionKey}`);
  return collection.id;
}

/** An item already in the library with this DOI or PMID, or null. */
async function findExisting(id: ParsedIdentifier): Promise<any | null> {
  if (id.type !== "DOI" && id.type !== "PMID") return null;
  const s = new Zotero.Search();
  s.libraryID = Zotero.Libraries.userLibraryID;
  s.addCondition("deleted", "false");
  if (id.type === "DOI") {
    s.addCondition("joinMode", "any");
    s.addCondition("DOI", "contains", id.value);
    s.addCondition("extra", "contains", id.value);
  } else {
    s.addCondition("extra", "contains", id.value);
  }
  const ids: number[] = await s.search();
  if (!ids.length) return null;
  const items: any[] = await Zotero.Items.getAsync(ids);
  // The search is a loose text match; confirm the identifier really is the item's own
  const match = items.find((item) => {
    if (!item.isRegularItem() || item.deleted) return false;
    const extra = item.getField("extra");
    if (id.type === "DOI") {
      const itemDOI = extractDOI(item.getField("DOI"), extra);
      return !!itemDOI && itemDOI.toLowerCase() === id.value.toLowerCase();
    }
    return extractPMID(extra) === id.value;
  });
  return match || null;
}

async function lookUp(
  id: ParsedIdentifier,
  collectionID: number | null,
): Promise<any | null> {
  const translate = new Zotero.Translate.Search();
  translate.setIdentifier(toTranslateIdentifier(id));
  const translators = await translate.getTranslators();
  if (!translators.length) return null;
  translate.setTranslator(translators);

  let timer: any;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Lookup timed out")),
      LOOKUP_TIMEOUT_MS,
    );
  });
  try {
    const items: any[] = await Promise.race([
      translate.translate({
        libraryID: Zotero.Libraries.userLibraryID,
        collections: collectionID ? [collectionID] : false,
        // The PDF comes through the queue, which can use the library proxy
        saveAttachments: false,
      }),
      timeout,
    ]);
    return (items && items[0]) || null;
  } finally {
    clearTimeout(timer);
  }
}

function summarize(item: any): Record<string, any> {
  const creators: any[] = item.getCreators?.() || [];
  const first = creators[0];
  return {
    itemKey: item.key,
    itemType: Zotero.ItemTypes.getName(item.itemTypeID),
    title: String(item.getField("title") || ""),
    firstCreator: first ? first.lastName || first.name || null : null,
    creatorCount: creators.length,
    date: item.getField("date") || null,
    publicationTitle: item.getField("publicationTitle") || null,
    doi: extractDOI(item.getField("DOI"), item.getField("extra")),
    pmid: extractPMID(item.getField("extra")),
  };
}

async function queuePdf(item: any): Promise<Record<string, any>> {
  if (itemHasPDF(item)) return { outcome: "not_needed", reason: "has_pdf" };
  const candidate = candidateFromItem(item);
  if (!candidate.doi) {
    return {
      outcome: "refused",
      reason: "no_doi",
      hint: "The PDF queue needs a DOI. Add it to the item, then call request_pdf.",
    };
  }
  return { outcome: await getPdfQueue().enqueue(candidate) };
}

export async function handleCaptureReference(args: any): Promise<any> {
  if (!isScopeEnabled("metadata")) throw new WriteDisabledError("metadata");
  if (!isScopeEnabled("import")) throw new WriteDisabledError("import");

  const id = parseIdentifier(args?.identifier);
  if (!id) {
    throw new Error(
      "identifier must be one DOI, PMID, arXiv ID or ISBN (a doi.org, PubMed or arXiv URL also works)",
    );
  }
  const wantPdf = args?.requestPdf !== false;
  const collectionID = args?.collectionKey
    ? resolveCollectionID(args.collectionKey)
    : null;
  const tags: string[] = Array.isArray(args?.tags)
    ? args.tags
        .filter((t: unknown) => typeof t === "string" && t.trim())
        .map((t: string) => t.trim().slice(0, 200))
        .slice(0, MAX_TAGS)
    : [];

  let item = await findExisting(id);
  const existed = !!item;
  if (!item) {
    item = await lookUp(id, collectionID);
    if (!item) {
      return {
        success: false,
        action: "capture_reference",
        identifier: id,
        outcome: "not_found",
        note:
          "Zotero's lookup found no record for this identifier. Check it for typos; " +
          "do not create the item from memory.",
        timestamp: new Date().toISOString(),
      };
    }
  }

  // Tags and collection are applied to an existing item too, so a capture
  // into a project always lands where the caller asked
  let changed = false;
  for (const tag of tags) {
    if (!item.hasTag(tag)) {
      item.addTag(tag, 0);
      changed = true;
    }
  }
  if (existed && collectionID && !item.inCollection(collectionID)) {
    item.addToCollection(collectionID);
    changed = true;
  }
  if (changed) await item.saveTx();

  return {
    success: true,
    action: "capture_reference",
    identifier: id,
    outcome: existed ? "already_in_library" : "created",
    item: summarize(item),
    pdf: wantPdf ? await queuePdf(item) : { outcome: "not_requested" },
    note: wantPdf
      ? "If the PDF was queued, the browser extension fetches it within a few minutes " +
        "while the browser is open and signed in to the library proxy. " +
        "Check with pdf_queue_status before reading the full text."
      : undefined,
    timestamp: new Date().toISOString(),
  };
}
