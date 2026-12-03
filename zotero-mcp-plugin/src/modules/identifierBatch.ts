/**
 * Tools that take a list of identifiers, so an agent working through a
 * search result makes one call instead of one per paper:
 *
 *   check_identifiers    which of these are already in the library (read)
 *   capture_references   add them, file them and queue their PDFs (write)
 *
 * Each answer is one short row per identifier, in the order given.
 */

import {
  ParsedIdentifier,
  captureOne,
  parseIdentifier,
  readCaptureOptions,
} from "./captureReference";
import { findExisting } from "./libraryLookup";
import { getPdfQueue } from "./pdfQueue";
import { itemHasPDF } from "./pdfQueueHandlers";

export const MAX_CHECK = 200;
export const MAX_CAPTURE = 25;
const TITLE_LENGTH = 120;

export interface IdentifierSlot {
  /** The text as the caller gave it */
  identifier: string;
  /** Null when the text isn't one identifier we know */
  parsed: ParsedIdentifier | null;
  /** Position of an earlier identical identifier in the same list */
  duplicateOf: number | null;
}

/**
 * Read the `identifiers` argument: a non-empty list of strings, at most
 * `max` long. Pure. Repeats are marked so a paper is looked up once.
 */
export function readIdentifierList(
  input: unknown,
  max: number,
): IdentifierSlot[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error("identifiers must be a non-empty list of strings");
  }
  if (input.length > max) {
    throw new Error(
      `Too many identifiers: ${input.length} given, at most ${max} in one call. Split the list.`,
    );
  }
  const seen = new Map<string, number>();
  return input.map((raw, index) => {
    const identifier = typeof raw === "string" ? raw.trim() : String(raw);
    const parsed = parseIdentifier(raw);
    let duplicateOf: number | null = null;
    if (parsed) {
      const key = `${parsed.type}:${parsed.value.toLowerCase()}`;
      if (seen.has(key)) duplicateOf = seen.get(key)!;
      else seen.set(key, index);
    }
    return { identifier, parsed, duplicateOf };
  });
}

function shortTitle(item: any): string {
  const title = String(item.getField("title") || "");
  return title.length > TITLE_LENGTH
    ? title.slice(0, TITLE_LENGTH - 1) + "…"
    : title;
}

/** The DOI and PMID to look for. arXiv papers are held under their arXiv DOI. */
function lookupKeys(id: ParsedIdentifier): {
  doi: string | null;
  pmid: string | null;
} {
  if (id.type === "DOI") return { doi: id.value, pmid: null };
  if (id.type === "PMID") return { doi: null, pmid: id.value };
  if (id.type === "arXiv") {
    return { doi: `10.48550/arXiv.${id.value}`, pmid: null };
  }
  return { doi: null, pmid: null };
}

export async function handleCheckIdentifiers(args: any): Promise<any> {
  const slots = readIdentifierList(args?.identifiers, MAX_CHECK);
  const queue = getPdfQueue();

  const rows: Record<string, any>[] = [];
  for (const slot of slots) {
    const row: Record<string, any> = { identifier: slot.identifier };
    if (!slot.parsed) {
      row.held = null;
      row.reason = "not_an_identifier";
    } else if (slot.duplicateOf !== null) {
      // Same answer as the earlier row; pointing at it keeps the list short
      row.held = rows[slot.duplicateOf].held;
      row.itemKey = rows[slot.duplicateOf].itemKey;
      row.duplicateOf = slot.duplicateOf;
    } else if (slot.parsed.type === "ISBN") {
      row.held = null;
      row.reason = "isbn_not_checked";
    } else {
      const { doi, pmid } = lookupKeys(slot.parsed);
      const item = await findExisting(doi, pmid);
      row.held = !!item;
      if (item) {
        const hasPdf = itemHasPDF(item);
        row.itemKey = item.key;
        row.title = shortTitle(item);
        row.hasPdf = hasPdf;
        if (!hasPdf) {
          const [entry] = await queue.list({ itemKeys: [item.key] });
          row.pdfQueue = entry ? entry.status : null;
        }
      }
    }
    rows.push(row);
  }

  return {
    checked: rows.length,
    held: rows.filter((r) => r.held === true).length,
    notHeld: rows.filter((r) => r.held === false).length,
    notChecked: rows.filter((r) => r.held === null).length,
    results: rows,
    note:
      "held: false means no item has exactly this DOI or PMID. " +
      "A paper saved without its identifier would not be found.",
  };
}

export async function handleCaptureReferences(args: any): Promise<any> {
  const options = readCaptureOptions(args);
  const slots = readIdentifierList(args?.identifiers, MAX_CAPTURE);

  const rows: Record<string, any>[] = [];
  for (const slot of slots) {
    const row: Record<string, any> = { identifier: slot.identifier };
    if (!slot.parsed) {
      row.outcome = "not_an_identifier";
    } else if (slot.duplicateOf !== null) {
      row.outcome = "duplicate_in_list";
      row.itemKey = rows[slot.duplicateOf].itemKey;
      row.duplicateOf = slot.duplicateOf;
    } else {
      try {
        const result = await captureOne(slot.parsed, options);
        row.outcome = result.outcome;
        if (result.outcome !== "not_found") {
          row.itemKey = result.item.itemKey;
          row.title = String(result.item.title || "").slice(0, TITLE_LENGTH);
          row.firstCreator = result.item.firstCreator;
          row.date = result.item.date;
          row.pdf = result.pdf.reason
            ? `${result.pdf.outcome}:${result.pdf.reason}`
            : result.pdf.outcome;
        }
      } catch (e: any) {
        // One bad lookup must not lose the rest of the list
        row.outcome = "error";
        row.error = String(e?.message || e).slice(0, 200);
        if (e?.name === "PdfQueueFullError") row.outcome = "queue_full";
      }
    }
    rows.push(row);
  }

  const count = (outcome: string) =>
    rows.filter((r) => r.outcome === outcome).length;
  return {
    success: true,
    action: "capture_references",
    requested: rows.length,
    created: count("created"),
    alreadyInLibrary: count("already_in_library"),
    notFound: count("not_found"),
    failed: rows.filter((r) =>
      ["error", "queue_full", "not_an_identifier"].includes(r.outcome),
    ).length,
    results: rows,
    note:
      "Check each created row's title against the paper you meant: a wrong identifier adds the wrong paper. " +
      "not_found means Zotero's lookup has no record; do not create the item from memory. " +
      "Queued PDFs arrive through the browser extension; check with pdf_queue_status.",
    timestamp: new Date().toISOString(),
  };
}
