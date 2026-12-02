/**
 * Find a library item by its DOI or PMID. Shared by capture_reference and
 * the connector's library-status endpoint.
 */

import { extractDOI, extractPMID } from "./pdfQueue";

declare const Zotero: any;

/**
 * An item's PMID. Zotero 10 has a PMID field; earlier versions keep it as a
 * "PMID: n" line in Extra.
 */
export function itemPMID(item: any): string | null {
  let field = "";
  try {
    field = String(item.getField("PMID") || "").trim();
  } catch {
    // No such field in this Zotero version
  }
  if (/^\d{1,9}$/.test(field)) return field;
  return extractPMID(item.getField("extra"));
}

/** An item already in the library with this DOI or PMID, or null. */
export async function findExisting(
  doi: string | null,
  pmid: string | null,
): Promise<any | null> {
  const ids = new Set<number>();
  const run = async (field: string, value: string) => {
    try {
      const s = new Zotero.Search();
      s.libraryID = Zotero.Libraries.userLibraryID;
      s.addCondition("deleted", "false");
      s.addCondition(field, "contains", value);
      for (const id of await s.search()) ids.add(id);
    } catch {
      // A field this Zotero version doesn't have as a search condition
    }
  };
  if (doi) {
    await run("DOI", doi);
    await run("extra", doi);
  }
  if (pmid) {
    await run("PMID", pmid);
    await run("extra", pmid);
  }
  if (!ids.size) return null;
  const items: any[] = await Zotero.Items.getAsync([...ids]);
  // The searches are loose text matches; confirm the identifier really is the item's own
  const match = items.find((item) => {
    if (!item.isRegularItem() || item.deleted) return false;
    if (doi) {
      const itemDOI = extractDOI(item.getField("DOI"), item.getField("extra"));
      if (itemDOI && itemDOI.toLowerCase() === doi.toLowerCase()) return true;
    }
    return !!pmid && itemPMID(item) === pmid;
  });
  return match || null;
}
