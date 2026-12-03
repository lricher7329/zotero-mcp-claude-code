/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Tests for the connector's on-page panel endpoints: library status by DOI
 * or PMID, and a PDF request for one item.
 */

import { expect } from "chai";

// serverPreferences reads Zotero.Prefs as it loads
(globalThis as any).Zotero = {
  ...((globalThis as any).Zotero || {}),
  Prefs: ((globalThis as any).Zotero || {}).Prefs || {
    get: () => undefined,
    set: () => {},
  },
};
(globalThis as any).ztoolkit = { log: () => {} };

describe("library status endpoints", function () {
  let items: any[];
  let attachments: Record<string, any>;
  let scopes: Record<string, boolean>;
  let queueFile: any;
  let status: (requestData: any) => Promise<any>;
  let request: (requestData: any) => Promise<any>;
  let open: (requestData: any) => Promise<any>;
  let opened: string[];
  let filing: (requestData: any) => Promise<any>;
  let collections: any[];
  let savedGlobals: Record<string, any>;
  let savedScopeCheck: any;

  const makeItem = (
    key: string,
    fields: Record<string, string>,
    attachmentIDs: string[] = [],
  ) => {
    const item: any = {
      key,
      id: key,
      deleted: false,
      isRegularItem: () => true,
      getField: (f: string) => fields[f] || "",
      getAttachments: () => attachmentIDs,
      _collections: [] as number[],
      _tags: [] as string[],
      _saves: 0,
      getCollections: () => item._collections,
      setCollections: (ids: number[]) => {
        item._collections = ids;
      },
      getTags: () => [
        ...item._tags.map((tag: string) => ({ tag })),
        ...(item._autoTags || []).map((tag: string) => ({ tag, type: 1 })),
      ],
      removeTag: (tag: string) => {
        const had = item._tags.includes(tag);
        item._tags = item._tags.filter((t: string) => t !== tag);
        return had;
      },
      addTag: (tag: string) => {
        if (!item._tags.includes(tag)) item._tags.push(tag);
      },
      saveTx: async () => {
        item._saves++;
      },
    };
    return item;
  };

  const call = async (handler: any, data: any) => {
    const [code, type, body] = await handler({ data });
    expect(type).to.equal("application/json");
    return { code, body: JSON.parse(body) };
  };

  before(function () {
    savedGlobals = {
      Zotero: (globalThis as any).Zotero,
      IOUtils: (globalThis as any).IOUtils,
      PathUtils: (globalThis as any).PathUtils,
    };
    savedScopeCheck = require("../src/modules/serverPreferences")
      .serverPreferences.isScopeEnabled;
    (globalThis as any).ztoolkit = { log: () => {} };
    (globalThis as any).PathUtils = { join: (...p: string[]) => p.join("/") };
    (globalThis as any).IOUtils = {
      exists: async () => queueFile !== undefined,
      readJSON: async () => queueFile,
      writeJSON: async (_p: string, data: any) => {
        queueFile = JSON.parse(JSON.stringify(data));
      },
    };
    class Search {
      libraryID = 0;
      private value = "";
      addCondition(field: string, _op: string, value?: string) {
        if (field !== "deleted") this.value = String(value);
      }
      // As loose as the real thing: any field containing the text, any case
      async search() {
        return items
          .filter((i) =>
            ["DOI", "PMID", "extra", "title"].some((f) =>
              i.getField(f).toLowerCase().includes(this.value.toLowerCase()),
            ),
          )
          .map((i) => i.id);
      }
    }
    (globalThis as any).Zotero = {
      ...((globalThis as any).Zotero || {}),
      Prefs: { get: () => undefined, set: () => {} },
      DataDirectory: { dir: "/data" },
      Libraries: { userLibraryID: 1 },
      Search,
      Items: {
        getAsync: async (ids: string[]) =>
          items.filter((i) => ids.includes(i.id)),
        get: (id: string) => attachments[id],
        getByLibraryAndKey: (_lib: number, key: string) =>
          items.find((i) => i.key === key) ||
          Object.values(attachments).find((a: any) => a.key === key) ||
          false,
      },
      Collections: {
        getByLibrary: () => collections,
        getByLibraryAndKey: (_lib: number, key: string) =>
          collections.find((c) => c.key === key) || false,
      },
      Tags: {
        getAll: async () => [
          { tag: "Migraine", type: 0 },
          { tag: "migraine", type: 1 },
          { tag: "Chronic migraine", type: 0 },
          { tag: "Migraine", type: 1 },
          { tag: "Autonomic", type: 0 },
          { tag: "mig-trial", type: 0 },
        ],
      },
      Reader: {
        open: async (id: string) => {
          opened.push(`reader:${id}`);
        },
      },
      getActiveZoteroPane: () => ({
        selectItem: async (id: string) => {
          opened.push(`select:${id}`);
        },
      }),
      getMainWindow: () => ({ focus: () => opened.push("focus") }),
      Utilities: { Internal: { activate: () => opened.push("activate") } },
    };
    require("../src/modules/serverPreferences").serverPreferences.isScopeEnabled =
      (s: string) => !!scopes[s];
    const mod = require("../src/modules/libraryStatusEndpoint");
    status = mod.handleLibraryStatus;
    request = mod.handleQueueRequest;
    open = mod.handleOpenItem;
    filing = require("../src/modules/itemFilingEndpoint").handleItemFiling;
  });

  after(function () {
    Object.assign(globalThis as any, savedGlobals);
    require("../src/modules/serverPreferences").serverPreferences.isScopeEnabled =
      savedScopeCheck;
    require("../src/modules/pdfQueue").resetPdfQueue();
  });

  beforeEach(function () {
    require("../src/modules/pdfQueue").resetPdfQueue();
    queueFile = undefined;
    scopes = { import: true };
    opened = [];
    collections = [
      { id: 2, key: "COLLMIGR", name: "Migraine", parentKey: false },
      { id: 1, key: "COLLHEAD", name: "Headache", parentKey: false },
      { id: 3, key: "COLLCLUS", name: "Cluster", parentKey: "COLLHEAD" },
      { id: 4, key: "COLLGONE", name: "Old", parentKey: false, deleted: true },
    ];
    attachments = {
      PDF1: {
        key: "PDFKEY01",
        id: "PDF1",
        isAttachment: () => true,
        deleted: false,
        attachmentContentType: "application/pdf",
      },
    };
    items = [
      makeItem("WITHPDF1", { DOI: "10.1000/has-pdf", title: "Held" }, ["PDF1"]),
      makeItem("NOPDF001", { DOI: "10.1000/no-pdf", title: "No file" }),
      makeItem("PMIDONLY", { PMID: "4053936", title: "By PMID" }),
      makeItem("NODOI001", { title: "No identifier" }),
      makeItem("MENTIONS", {
        title: "A reply to 10.1000/other",
        extra: "see 10.1000/other and 99999",
      }),
    ];
  });

  describe("libraryStatus", function () {
    it("needs a DOI or a PMID", async function () {
      for (const data of [{}, { doi: "not a doi" }, { pmid: "abc" }, null]) {
        expect((await call(status, data)).code).to.equal(400);
      }
    });

    it("reports an item held with its PDF", async function () {
      const { code, body } = await call(status, {
        doi: "https://doi.org/10.1000/HAS-PDF",
      });
      expect(code).to.equal(200);
      expect(body).to.deep.equal({
        inLibrary: true,
        itemKey: "WITHPDF1",
        title: "Held",
        hasPDF: true,
        pdfKey: "PDFKEY01",
        queueStatus: null,
        queuePosition: null,
        queueWaiting: null,
        lastError: null,
      });
    });

    it("reports an item held without a PDF", async function () {
      const { body } = await call(status, { doi: "10.1000/no-pdf" });
      expect(body.inLibrary).to.equal(true);
      expect(body.hasPDF).to.equal(false);
      expect(body.pdfKey).to.equal(null);
      expect(body.queueStatus).to.equal(null);
    });

    it("finds an item held under its PMID only", async function () {
      const { body } = await call(status, {
        doi: "10.1000/unknown-here",
        pmid: "4053936",
      });
      expect(body.itemKey).to.equal("PMIDONLY");
    });

    it("says so when the paper isn't in the library", async function () {
      const { code, body } = await call(status, { doi: "10.1000/absent" });
      expect(code).to.equal(200);
      expect(body).to.deep.equal({ inLibrary: false });
    });

    it("doesn't count an item that only mentions the identifier", async function () {
      expect(
        (await call(status, { doi: "10.1000/other" })).body.inLibrary,
      ).to.equal(false);
      expect((await call(status, { pmid: "99999" })).body.inLibrary).to.equal(
        false,
      );
    });

    it("carries the queue's state and last error", async function () {
      await call(request, { itemKey: "NOPDF001" });
      let { body } = await call(status, { doi: "10.1000/no-pdf" });
      expect(body.queueStatus).to.equal("queued");
      // Asked for from the browser card, so it is first in line
      expect(body.queuePosition).to.equal(1);
      expect(body.queueWaiting).to.equal(1);

      const queue = require("../src/modules/pdfQueue").getPdfQueue();
      await queue.claimNext();
      await queue.fail("NOPDF001", "No PDF link on example.org", {
        retry: false,
      });
      ({ body } = await call(status, { doi: "10.1000/no-pdf" }));
      expect(body.queueStatus).to.equal("failed");
      expect(body.lastError).to.equal("No PDF link on example.org");
    });
  });

  describe("openItem", function () {
    it("opens a PDF in the reader and brings Zotero forward", async function () {
      const { code, body } = await call(open, {
        itemKey: "PDFKEY01",
        what: "pdf",
      });
      expect(code).to.equal(200);
      expect(body).to.deep.equal({ opened: true });
      expect(opened).to.deep.equal(["reader:PDF1", "activate"]);
    });

    it("selects an item in the library", async function () {
      await call(open, { itemKey: "NOPDF001", what: "item" });
      expect(opened).to.deep.equal(["select:NOPDF001", "focus", "activate"]);
    });

    it("refuses a bad key, a missing item, and a non-PDF as a PDF", async function () {
      expect((await call(open, { itemKey: "../etc" })).code).to.equal(400);
      expect((await call(open, { itemKey: "ZZZZZZZZ" })).code).to.equal(404);
      expect(
        (await call(open, { itemKey: "NOPDF001", what: "pdf" })).code,
      ).to.equal(400);
      expect(opened).to.deep.equal([]);
    });
  });

  describe("itemFiling", function () {
    beforeEach(function () {
      scopes = { collections: true, tags: true };
    });

    it("lists the collections as a tree with the item's own ticked", async function () {
      items[1]._collections = [3];
      items[1]._tags = ["autonomic"];
      // Keywords that came with the record are left out
      items[1]._autoTags = ["Humans", "Adult"];
      const { code, body } = await call(filing, { itemKey: "NOPDF001" });
      expect(code).to.equal(200);
      expect(body).to.deep.equal({
        itemKey: "NOPDF001",
        collections: [
          { key: "COLLHEAD", name: "Headache", level: 0, member: false },
          { key: "COLLCLUS", name: "Cluster", level: 1, member: true },
          { key: "COLLMIGR", name: "Migraine", level: 0, member: false },
        ],
        tags: ["autonomic"],
        canFile: true,
        canTag: true,
      });
      expect(items[1]._saves).to.equal(0);
    });

    it("sets the collections and adds tags in one save", async function () {
      items[1]._collections = [3];
      const { body } = await call(filing, {
        itemKey: "NOPDF001",
        collections: ["COLLMIGR", "COLLHEAD"],
        addTags: [" rct ", "", "rct"],
      });
      expect(items[1]._collections).to.deep.equal([2, 1]);
      expect(items[1]._tags).to.deep.equal(["rct"]);
      expect(items[1]._saves).to.equal(1);
      expect(
        body.collections.filter((c: any) => c.member).map((c: any) => c.key),
      ).to.deep.equal(["COLLHEAD", "COLLMIGR"]);
    });

    it("changes nothing if a collection is unknown or in the trash", async function () {
      for (const key of ["ZZZZZZZZ", "COLLGONE", "bad"]) {
        const { code } = await call(filing, {
          itemKey: "NOPDF001",
          collections: ["COLLHEAD", key],
        });
        expect(code, key).to.equal(400);
      }
      expect(items[1]._collections).to.deep.equal([]);
      expect(items[1]._saves).to.equal(0);
    });

    it("removes a tag, and saves nothing when the item never had it", async function () {
      items[1]._tags = ["autonomic", "rct"];
      let res = await call(filing, {
        itemKey: "NOPDF001",
        removeTags: ["rct"],
      });
      expect(res.body.tags).to.deep.equal(["autonomic"]);
      expect(items[1]._saves).to.equal(1);
      res = await call(filing, { itemKey: "NOPDF001", removeTags: ["nope"] });
      expect(items[1]._saves).to.equal(1);
      scopes = { collections: true };
      res = await call(filing, {
        itemKey: "NOPDF001",
        removeTags: ["autonomic"],
      });
      expect(res.code).to.equal(403);
    });

    it("honours the collections and tags scopes, and still reads without them", async function () {
      scopes = {};
      let res = await call(filing, {
        itemKey: "NOPDF001",
        collections: ["COLLHEAD"],
      });
      expect(res.code).to.equal(403);
      expect(res.body.scope).to.equal("collections");
      res = await call(filing, { itemKey: "NOPDF001", addTags: ["x"] });
      expect(res.body.scope).to.equal("tags");
      res = await call(filing, { itemKey: "NOPDF001" });
      expect(res.code).to.equal(200);
      expect(res.body.canFile).to.equal(false);
      expect(items[1]._saves).to.equal(0);
    });

    it("refuses a bad or unknown item", async function () {
      expect((await call(filing, {})).code).to.equal(400);
      expect((await call(filing, { itemKey: "ZZZZZZZZ" })).code).to.equal(404);
    });
  });

  describe("tagSearch", function () {
    let search: (requestData: any) => Promise<any>;

    before(function () {
      search = require("../src/modules/itemFilingEndpoint").handleTagSearch;
    });

    it("puts names that start with the text before names that contain it", async function () {
      const { code, body } = await call(search, { query: " MIG" });
      expect(code).to.equal(200);
      expect(body.tags).to.deep.equal([
        "mig-trial",
        "migraine",
        "Migraine",
        "Chronic migraine",
      ]);
    });

    it("returns nothing for an empty or missing query", async function () {
      expect((await call(search, { query: "  " })).body.tags).to.deep.equal([]);
      expect((await call(search, {})).body.tags).to.deep.equal([]);
    });
  });

  describe("pdfQueue/request", function () {
    it("queues an item that has a DOI and no PDF", async function () {
      const { code, body } = await call(request, { itemKey: "NOPDF001" });
      expect(code).to.equal(200);
      expect(body.outcome).to.equal("queued");
      expect(
        (await call(request, { itemKey: "NOPDF001" })).body.outcome,
      ).to.equal("already_queued");
    });

    it("refuses as request_pdf does", async function () {
      expect((await call(request, { itemKey: "WITHPDF1" })).body).to.deep.equal(
        { outcome: "refused", reason: "already_has_pdf" },
      );
      expect(
        (await call(request, { itemKey: "NODOI001" })).body.reason,
      ).to.equal("no_doi");
      expect(
        (await call(request, { itemKey: "ZZZZZZZZ" })).body.outcome,
      ).to.equal("error");
      expect((await call(request, {})).code).to.equal(400);
    });

    it("needs the import scope", async function () {
      scopes = {};
      const { code, body } = await call(request, { itemKey: "NOPDF001" });
      expect(code).to.equal(403);
      expect(body.error).to.equal("IMPORT_SCOPE_DISABLED");
    });
  });
});
