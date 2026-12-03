/**
 * export_bibtex: BibTeX or BibLaTeX for a list of items, with the citation
 * key each entry carries, so a draft's bibliography can be written straight
 * from the library.
 *
 * Uses Zotero's own BibTeX translators, which take the key from the item's
 * citationKey field (Better BibTeX fills it) and make one up for an item
 * that has none.
 */

declare const Zotero: any;

const TRANSLATORS: Record<string, string> = {
  bibtex: "9cb70025-a888-4a29-a210-93ec52da40d4",
  biblatex: "b6e39b57-8942-4d11-8259-342c46ce395f",
};
export const MAX_EXPORT_ITEMS = 300;
const ZOTERO_KEY_RE = /^[A-Z0-9]{8}$/;

/** The item's own citation key, or null when it has none. */
export function itemCitationKey(item: any): string | null {
  try {
    const key = String(item.getField("citationKey") || "").trim();
    if (key) return key;
  } catch {
    // No such field in this Zotero version
  }
  const extra = String(item.getField("extra") || "");
  const m = extra.match(/(?:^|\n)\s*Citation\s*Key\s*:?\s*(\S+)/i);
  return m ? m[1] : null;
}

function runExport(items: any[], translatorID: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const translation = new Zotero.Translate.Export();
    translation.setItems(items.slice());
    translation.setTranslator(translatorID);
    translation.setHandler("done", (obj: any, worked: boolean) => {
      if (worked) resolve(String(obj.string || ""));
      else reject(new Error("Zotero's export failed"));
    });
    translation.translate();
  });
}

export async function handleExportBibtex(args: any): Promise<any> {
  const format = args?.format || "bibtex";
  if (!TRANSLATORS[format]) {
    throw new Error("format must be bibtex or biblatex");
  }
  const libraryID = Zotero.Libraries.userLibraryID;
  const wanted: string[] = [];

  if (args?.itemKeys !== undefined) {
    if (!Array.isArray(args.itemKeys)) {
      throw new Error("itemKeys must be a list of item keys");
    }
    for (const key of args.itemKeys) {
      if (typeof key !== "string" || !ZOTERO_KEY_RE.test(key)) {
        throw new Error(`Invalid item key: ${String(key).slice(0, 40)}`);
      }
      if (!wanted.includes(key)) wanted.push(key);
    }
  }
  if (args?.collectionKey !== undefined) {
    if (
      typeof args.collectionKey !== "string" ||
      !ZOTERO_KEY_RE.test(args.collectionKey)
    ) {
      throw new Error("Invalid collectionKey format (expected 8-char A-Z/0-9)");
    }
    const collection = Zotero.Collections.getByLibraryAndKey(
      libraryID,
      args.collectionKey,
    );
    if (!collection) {
      throw new Error(`Collection not found: ${args.collectionKey}`);
    }
    for (const item of collection.getChildItems()) {
      if (!wanted.includes(item.key)) wanted.push(item.key);
    }
  }
  if (!wanted.length) {
    throw new Error("Give itemKeys, a collectionKey, or both");
  }
  if (wanted.length > MAX_EXPORT_ITEMS) {
    throw new Error(
      `Too many items: ${wanted.length}, at most ${MAX_EXPORT_ITEMS} in one call. Split the list.`,
    );
  }

  const items: any[] = [];
  const skipped: { itemKey: string; reason: string }[] = [];
  for (const key of wanted) {
    const item = Zotero.Items.getByLibraryAndKey(libraryID, key);
    if (!item) skipped.push({ itemKey: key, reason: "not_found" });
    else if (item.deleted) skipped.push({ itemKey: key, reason: "in_trash" });
    else if (!item.isRegularItem()) {
      // Collections hold notes and loose attachments too; only say so for
      // keys the caller named
      if (args?.itemKeys?.includes(key)) {
        skipped.push({ itemKey: key, reason: "not_a_regular_item" });
      }
    } else items.push(item);
  }

  const text = items.length ? await runExport(items, TRANSLATORS[format]) : "";
  const keys = items.map((item) => ({
    itemKey: item.key,
    citationKey: itemCitationKey(item),
  }));
  const withoutKey = keys.filter((k) => !k.citationKey).length;

  return {
    format,
    itemCount: items.length,
    keys,
    skipped,
    note: withoutKey
      ? `${withoutKey} item(s) have no citation key of their own; their entries use a key Zotero made up, which can change. Read it from the entry.`
      : undefined,
    bibtex: text,
  };
}
