/**
 * Endpoint behind the collection picker on the browser connector's card:
 *
 *   POST /connector/itemFiling  { itemKey }
 *     -> { itemKey, collections: [{ key, name, level, member }], tags, canFile, canTag }
 *        (tags: the ones added by hand, not the automatic keywords)
 *   POST /connector/itemFiling  { itemKey, collections?: [keys], addTags?: [names], removeTags?: [names] }
 *     -> the same, after the change
 *
 * `collections` is the full set the item should be in afterwards. Changing
 * collections needs the `collections` write scope and adding tags the `tags`
 * scope, as the matching MCP tools do. Reading needs neither.
 *
 *   POST /connector/tagSearch  { query }
 *     -> { tags: [names] }
 *
 * The library's tags that match what was typed, for the card's tag box:
 * names starting with the text first, then names containing it.
 */

import { isScopeEnabled } from "./writeHandlers";
import { makeEndpoint } from "./pdfQueueEndpoints";

declare const Zotero: any;

const PATH = "/connector/itemFiling";
const ZOTERO_KEY_RE = /^[A-Z0-9]{8}$/;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 200;
const TAG_SEARCH_PATH = "/connector/tagSearch";
const MAX_TAG_MATCHES = 8;

const json = (status: number, body: Record<string, any>) => [
  status,
  "application/json",
  JSON.stringify(body),
];

interface CollectionRow {
  key: string;
  name: string;
  level: number;
  member: boolean;
}

/** Every collection in the library, parents before children, by name. */
function collectionRows(memberIDs: Set<number>): CollectionRow[] {
  const all: any[] =
    Zotero.Collections.getByLibrary(Zotero.Libraries.userLibraryID, true) || [];
  const children = new Map<string, any[]>();
  for (const c of all) {
    if (c.deleted) continue;
    const parent = c.parentKey || "";
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(c);
  }
  const rows: CollectionRow[] = [];
  const walk = (parentKey: string, level: number) => {
    const list = (children.get(parentKey) || []).sort((a, b) =>
      String(a.name).localeCompare(String(b.name)),
    );
    for (const c of list) {
      rows.push({
        key: c.key,
        name: String(c.name),
        level,
        member: memberIDs.has(c.id),
      });
      walk(c.key, level + 1);
    }
  };
  walk("", 0);
  return rows;
}

function describe(item: any): Record<string, any> {
  return {
    itemKey: item.key,
    collections: collectionRows(new Set(item.getCollections())),
    // Only the tags someone added. Automatic ones (type 1: the publisher's or
    // PubMed's keywords, saved with the item) would crowd the card.
    tags: (item.getTags() || [])
      .filter((t: any) => t.type !== 1)
      .map((t: any) => String(t.tag)),
    canFile: isScopeEnabled("collections"),
    canTag: isScopeEnabled("tags"),
  };
}

export async function handleItemFiling(requestData: any): Promise<any> {
  const data = requestData?.data || {};
  if (typeof data.itemKey !== "string" || !ZOTERO_KEY_RE.test(data.itemKey)) {
    return json(400, { error: "ITEM_KEY_REQUIRED" });
  }
  const libraryID = Zotero.Libraries.userLibraryID;
  const item = Zotero.Items.getByLibraryAndKey(libraryID, data.itemKey);
  if (!item || item.deleted || !item.isRegularItem()) {
    return json(404, { error: "ITEM_NOT_FOUND" });
  }

  let changed = false;
  if (Array.isArray(data.collections)) {
    if (!isScopeEnabled("collections")) {
      return json(403, { error: "SCOPE_DISABLED", scope: "collections" });
    }
    const ids: number[] = [];
    for (const key of data.collections) {
      const collection =
        typeof key === "string" && ZOTERO_KEY_RE.test(key)
          ? Zotero.Collections.getByLibraryAndKey(libraryID, key)
          : null;
      if (!collection || collection.deleted) {
        return json(400, { error: "COLLECTION_NOT_FOUND", key });
      }
      ids.push(collection.id);
    }
    item.setCollections(ids);
    changed = true;
  }
  if (Array.isArray(data.addTags)) {
    const tags = data.addTags
      .filter((t: unknown) => typeof t === "string" && t.trim())
      .map((t: string) => t.trim().slice(0, MAX_TAG_LENGTH))
      .slice(0, MAX_TAGS);
    if (tags.length) {
      if (!isScopeEnabled("tags")) {
        return json(403, { error: "SCOPE_DISABLED", scope: "tags" });
      }
      for (const tag of tags) item.addTag(tag, 0);
      changed = true;
    }
  }
  if (Array.isArray(data.removeTags)) {
    const tags = data.removeTags
      .filter((t: unknown) => typeof t === "string" && t)
      .slice(0, MAX_TAGS);
    if (tags.length) {
      if (!isScopeEnabled("tags")) {
        return json(403, { error: "SCOPE_DISABLED", scope: "tags" });
      }
      for (const tag of tags) {
        if (item.removeTag(tag)) changed = true;
      }
    }
  }
  if (changed) await item.saveTx();
  return json(200, describe(item));
}

export async function handleTagSearch(requestData: any): Promise<any> {
  const raw = requestData?.data?.query;
  const query = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!query || query.length > MAX_TAG_LENGTH) return json(200, { tags: [] });
  const all: any[] =
    (await Zotero.Tags.getAll(Zotero.Libraries.userLibraryID)) || [];
  // The same name can be there twice, once typed and once automatic
  const names = [...new Set(all.map((t) => String(t.tag)))];
  const starts: string[] = [];
  const contains: string[] = [];
  for (const name of names) {
    const at = name.toLowerCase().indexOf(query);
    if (at === 0) starts.push(name);
    else if (at > 0) contains.push(name);
  }
  const byName = (a: string, b: string) => a.localeCompare(b);
  return json(200, {
    tags: [...starts.sort(byName), ...contains.sort(byName)].slice(
      0,
      MAX_TAG_MATCHES,
    ),
  });
}

export function registerItemFilingEndpoint(): void {
  Zotero.Server.Endpoints[PATH] = makeEndpoint(handleItemFiling, [
    "application/json",
  ]);
  Zotero.Server.Endpoints[TAG_SEARCH_PATH] = makeEndpoint(handleTagSearch, [
    "application/json",
  ]);
}

export function unregisterItemFilingEndpoint(): void {
  const endpoints = Zotero.Server?.Endpoints;
  if (endpoints) {
    delete endpoints[PATH];
    delete endpoints[TAG_SEARCH_PATH];
  }
}
