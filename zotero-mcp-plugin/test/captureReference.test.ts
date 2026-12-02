/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Tests for capture_reference: the identifier parser (pure) and the handler
 * with only the Zotero calls it makes mocked.
 */

import { expect } from "chai";

// The module pulls in serverPreferences, which reads Zotero.Prefs as it
// loads, so a minimal stub has to exist before the require below.
(globalThis as any).Zotero = {
  ...((globalThis as any).Zotero || {}),
  Prefs: ((globalThis as any).Zotero || {}).Prefs || {
    get: () => undefined,
    set: () => {},
  },
};
(globalThis as any).ztoolkit = { log: () => {} };

const { parseIdentifier, toTranslateIdentifier } =
  require("../src/modules/captureReference") as {
    parseIdentifier: (input: unknown) => { type: string; value: string } | null;
    toTranslateIdentifier: (id: {
      type: string;
      value: string;
    }) => Record<string, string>;
  };

describe("capture_reference", function () {
  describe("parseIdentifier", function () {
    it("reads a DOI, bare or as a URL or label", function () {
      const want = { type: "DOI", value: "10.1056/NEJMoa0900854" };
      expect(parseIdentifier("10.1056/NEJMoa0900854")).to.deep.equal(want);
      expect(
        parseIdentifier(" https://doi.org/10.1056/NEJMoa0900854 "),
      ).to.deep.equal(want);
      expect(parseIdentifier("doi: 10.1056/NEJMoa0900854")).to.deep.equal(want);
    });

    it("reads a PMID from digits, a label or a PubMed URL", function () {
      const want = { type: "PMID", value: "22306045" };
      expect(parseIdentifier("22306045")).to.deep.equal(want);
      expect(parseIdentifier("PMID: 22306045")).to.deep.equal(want);
      expect(
        parseIdentifier("https://pubmed.ncbi.nlm.nih.gov/22306045/"),
      ).to.deep.equal(want);
    });

    it("reads an arXiv ID and drops the version", function () {
      expect(parseIdentifier("arXiv:2101.12345v2")).to.deep.equal({
        type: "arXiv",
        value: "2101.12345",
      });
      expect(
        parseIdentifier("https://arxiv.org/abs/hep-th/9901001"),
      ).to.deep.equal({ type: "arXiv", value: "hep-th/9901001" });
      expect(parseIdentifier("2101.12345")).to.deep.equal({
        type: "arXiv",
        value: "2101.12345",
      });
    });

    it("reads an ISBN with hyphens or a label", function () {
      expect(parseIdentifier("ISBN 978-0-19-852663-6")).to.deep.equal({
        type: "ISBN",
        value: "9780198526636",
      });
      expect(parseIdentifier("0-19-852663-x")).to.deep.equal({
        type: "ISBN",
        value: "019852663X",
      });
    });

    it("refuses anything that isn't one identifier", function () {
      for (const bad of [
        "",
        "   ",
        null,
        42,
        "Ewing 1985 autonomic function tests",
        "10.1056/a and 10.1056/b",
        "https://example.com/paper",
        "x".repeat(400),
      ]) {
        expect(parseIdentifier(bad), String(bad)).to.equal(null);
      }
    });

    it("shapes the identifier for Zotero's lookup", function () {
      expect(
        toTranslateIdentifier({ type: "PMID", value: "22306045" }),
      ).to.deep.equal({ PMID: "22306045" });
    });
  });

  describe("handler", function () {
    let scopes: Record<string, boolean>;
    let searchHits: any[];
    let lookupResult: any[] | Error;
    let translatorsFound: number;
    let lookups: any[];
    let handle: (args: any) => Promise<any>;
    let queueFile: any;
    let saves: number;

    const makeItem = (
      key: string,
      fields: Record<string, string>,
      opts: any = {},
    ) => {
      const tags = new Set<string>(opts.tags || []);
      const collections = new Set<number>(opts.collections || []);
      return {
        key,
        id: key,
        itemTypeID: 1,
        deleted: false,
        isRegularItem: () => true,
        getField: (f: string) => fields[f] || "",
        getAttachments: () => opts.attachments || [],
        getCreators: () => [{ lastName: "Ewing" }, { lastName: "Clarke" }],
        hasTag: (t: string) => tags.has(t),
        addTag: (t: string) => tags.add(t),
        inCollection: (id: number) => collections.has(id),
        addToCollection: (id: number) => collections.add(id),
        saveTx: async () => {
          saves++;
        },
        _tags: tags,
        _collections: collections,
      };
    };

    // Other suites install their own Zotero mocks and share the queue, so
    // everything this suite touches is put back afterwards
    let savedGlobals: Record<string, any>;
    let savedScopeCheck: any;

    after(function () {
      Object.assign(globalThis as any, savedGlobals);
      require("../src/modules/serverPreferences").serverPreferences.isScopeEnabled =
        savedScopeCheck;
      require("../src/modules/pdfQueue").resetPdfQueue();
    });

    before(function () {
      savedGlobals = {
        Zotero: (globalThis as any).Zotero,
        IOUtils: (globalThis as any).IOUtils,
        PathUtils: (globalThis as any).PathUtils,
      };
      savedScopeCheck = require("../src/modules/serverPreferences")
        .serverPreferences.isScopeEnabled;
      require("../src/modules/pdfQueue").resetPdfQueue();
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
        addCondition() {}
        async search() {
          return searchHits.map((i) => i.id);
        }
      }
      class TranslateSearch {
        setIdentifier(id: any) {
          lookups.push(id);
        }
        async getTranslators() {
          return new Array(translatorsFound).fill({});
        }
        setTranslator() {}
        async translate(options: any) {
          lookups.push(options);
          if (lookupResult instanceof Error) throw lookupResult;
          return lookupResult;
        }
      }
      (globalThis as any).Zotero = {
        ...((globalThis as any).Zotero || {}),
        Prefs: { get: () => undefined, set: () => {} },
        DataDirectory: { dir: "/data" },
        Libraries: { userLibraryID: 1 },
        Search,
        Translate: { Search: TranslateSearch },
        ItemTypes: { getName: () => "journalArticle" },
        Items: {
          getAsync: async (ids: string[]) =>
            searchHits.filter((i) => ids.includes(i.id)),
          get: () => undefined,
          getByLibraryAndKey: () => false,
        },
        Collections: {
          getByLibraryAndKey: (_lib: number, key: string) =>
            key === "COLL0001" ? { id: 7 } : false,
        },
      };
      const prefs = require("../src/modules/serverPreferences");
      prefs.serverPreferences.isScopeEnabled = (s: string) => !!scopes[s];
      handle =
        require("../src/modules/captureReference").handleCaptureReference;
    });

    beforeEach(function () {
      scopes = { metadata: true, import: true };
      searchHits = [];
      lookupResult = [];
      translatorsFound = 1;
      lookups = [];
      saves = 0;
    });

    const failure = async (args: any) => {
      try {
        await handle(args);
      } catch (e: any) {
        return e;
      }
      return null;
    };

    it("needs both the metadata and import scopes", async function () {
      scopes = { import: true };
      expect((await failure({ identifier: "10.1000/a" }))?.name).to.equal(
        "WriteDisabledError",
      );
      scopes = { metadata: true };
      expect((await failure({ identifier: "10.1000/a" }))?.name).to.equal(
        "WriteDisabledError",
      );
    });

    it("refuses text that isn't an identifier, without a lookup", async function () {
      const error = await failure({ identifier: "that Ewing paper" });
      expect(error?.message).to.match(/identifier must be one DOI/);
      expect(lookups).to.have.length(0);
    });

    it("creates the item from Zotero's lookup and queues its PDF", async function () {
      const item = makeItem("NEWCAP01", {
        title: "A trial",
        DOI: "10.1000/cap1",
        extra: "PMID: 123",
      });
      lookupResult = [item];
      const result = await handle({
        identifier: "https://doi.org/10.1000/cap1",
        collectionKey: "COLL0001",
        tags: ["to-read", " ", "to-read"],
      });
      expect(result.outcome).to.equal("created");
      expect(result.item).to.include({
        itemKey: "NEWCAP01",
        title: "A trial",
        firstCreator: "Ewing",
        creatorCount: 2,
        doi: "10.1000/cap1",
        pmid: "123",
      });
      expect(result.pdf).to.deep.equal({ outcome: "queued" });
      expect(lookups[0]).to.deep.equal({ DOI: "10.1000/cap1" });
      // Looked up once without saving (to check for a duplicate), then saved
      expect(lookups[1]).to.deep.equal({
        libraryID: false,
        collections: false,
        saveAttachments: false,
      });
      expect(lookups[3]).to.deep.equal({
        libraryID: 1,
        collections: [7],
        saveAttachments: false,
      });
      expect([...item._tags]).to.deep.equal(["to-read"]);
      expect(saves).to.equal(1);
    });

    it("reuses an item already in the library instead of looking it up", async function () {
      const existing = makeItem("OLDCAP01", {
        title: "Already here",
        DOI: "10.1000/CAP2",
      });
      // A loose text match on another item's Extra must not count
      const lookalike = makeItem("OLDCAP02", {
        title: "Cites it",
        DOI: "10.1000/other",
        extra: "see 10.1000/cap2",
      });
      searchHits = [lookalike, existing];
      const result = await handle({
        identifier: "10.1000/cap2",
        collectionKey: "COLL0001",
      });
      expect(result.outcome).to.equal("already_in_library");
      expect(result.item.itemKey).to.equal("OLDCAP01");
      expect(result.pdf.outcome).to.equal("queued");
      expect(lookups).to.have.length(0);
      expect([...existing._collections]).to.deep.equal([7]);
    });

    it("reuses an item held under its DOI when asked for by PMID", async function () {
      const existing = makeItem("OLDCAP06", {
        title: "Held by DOI only",
        DOI: "10.1000/cap6",
      });
      searchHits = [existing];
      // What the lookup returns when it isn't saving: plain item data
      lookupResult = [{ title: "Held by DOI only", DOI: "10.1000/cap6" }];
      const result = await handle({ identifier: "PMID: 555" });
      expect(result.outcome).to.equal("already_in_library");
      expect(result.item.itemKey).to.equal("OLDCAP06");
      // One lookup, not saved; nothing was created
      expect(lookups).to.have.length(2);
      expect(lookups[1].libraryID).to.equal(false);
    });

    it("recognises a PMID kept in Zotero 10's PMID field", async function () {
      searchHits = [makeItem("OLDCAP07", { title: "Has PMID", PMID: "777" })];
      const result = await handle({ identifier: "777", requestPdf: false });
      expect(result.outcome).to.equal("already_in_library");
      expect(result.item.pmid).to.equal("777");
      expect(lookups).to.have.length(0);
    });

    it("doesn't queue a PDF for an item that has one, or when told not to", async function () {
      (globalThis as any).Zotero.Items.get = (id: string) =>
        id === "PDFCAP01"
          ? { attachmentContentType: "application/pdf", deleted: false }
          : undefined;
      searchHits = [
        makeItem(
          "OLDCAP03",
          { DOI: "10.1000/cap3" },
          { attachments: ["PDFCAP01"] },
        ),
      ];
      expect((await handle({ identifier: "10.1000/cap3" })).pdf).to.deep.equal({
        outcome: "not_needed",
        reason: "has_pdf",
      });

      searchHits = [];
      lookupResult = [makeItem("NEWCAP04", { DOI: "10.1000/cap4" })];
      const result = await handle({
        identifier: "10.1000/cap4",
        requestPdf: false,
      });
      expect(result.pdf).to.deep.equal({ outcome: "not_requested" });
      expect(result.note).to.equal(undefined);
    });

    it("says so when the saved item has no DOI to fetch a PDF with", async function () {
      lookupResult = [makeItem("NEWCAP05", { title: "A book" })];
      const result = await handle({ identifier: "ISBN 978-0-19-852663-6" });
      expect(result.outcome).to.equal("created");
      expect(result.pdf).to.include({ outcome: "refused", reason: "no_doi" });
    });

    it("reports not_found when the lookup has nothing, and creates nothing", async function () {
      const none = await handle({ identifier: "10.1000/missing" });
      expect(none).to.include({ success: false, outcome: "not_found" });

      translatorsFound = 0;
      const noTranslator = await handle({ identifier: "10.1000/missing" });
      expect(noTranslator.outcome).to.equal("not_found");
      expect(saves).to.equal(0);
    });

    it("rejects an unknown collection before any lookup", async function () {
      const error = await failure({
        identifier: "10.1000/a",
        collectionKey: "NOPE0001",
      });
      expect(error?.message).to.match(/Collection not found/);
      expect(lookups).to.have.length(0);
    });
  });
});
