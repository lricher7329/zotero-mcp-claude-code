/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Tests for the list tools: check_identifiers, capture_references, and the
 * shorter pdf_queue_status answer. Only the Zotero calls they make are mocked.
 */

import { expect } from "chai";

(globalThis as any).Zotero = {
  ...((globalThis as any).Zotero || {}),
  Prefs: ((globalThis as any).Zotero || {}).Prefs || {
    get: () => undefined,
    set: () => {},
  },
};
(globalThis as any).ztoolkit = { log: () => {} };

describe("identifier list tools", function () {
  let items: any[];
  let lookups: Record<string, Record<string, string>>;
  let lookupCalls: string[];
  let scopes: Record<string, boolean>;
  let queueFile: any;
  let savedGlobals: Record<string, any>;
  let savedScopeCheck: any;
  let batch: any;
  let queueHandlers: any;

  const makeItem = (
    key: string,
    fields: Record<string, string>,
    hasPdf = false,
  ) => {
    const item: any = {
      key,
      id: key,
      deleted: false,
      itemTypeID: 1,
      isRegularItem: () => true,
      getField: (f: string) => fields[f] || "",
      getCreators: () => [{ lastName: "Wang" }],
      getAttachments: () => (hasPdf ? [`${key}-pdf`] : []),
      _tags: [] as string[],
      _collections: [] as number[],
      _saves: 0,
      hasTag: (t: string) => item._tags.includes(t),
      addTag: (t: string) => item._tags.push(t),
      inCollection: (id: number) => item._collections.includes(id),
      addToCollection: (id: number) => item._collections.push(id),
      saveTx: async () => {
        item._saves++;
      },
    };
    return item;
  };

  before(function () {
    savedGlobals = {
      Zotero: (globalThis as any).Zotero,
      IOUtils: (globalThis as any).IOUtils,
      PathUtils: (globalThis as any).PathUtils,
    };
    savedScopeCheck = require("../src/modules/serverPreferences")
      .serverPreferences.isScopeEnabled;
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
      async search() {
        return items
          .filter((i) =>
            ["DOI", "PMID", "extra"].some((f) =>
              i.getField(f).toLowerCase().includes(this.value.toLowerCase()),
            ),
          )
          .map((i) => i.id);
      }
    }
    // Zotero's lookup: knows only the identifiers listed in `lookups`
    class TranslateSearch {
      private id = "";
      setIdentifier(identifier: Record<string, string>) {
        this.id = Object.values(identifier)[0];
      }
      async getTranslators() {
        return [{}];
      }
      setTranslator() {}
      async translate(options: any) {
        lookupCalls.push(`${this.id}:${options.libraryID ? "save" : "peek"}`);
        const found = lookups[this.id];
        if (!found) return [];
        if (!options.libraryID) return [found];
        const saved = makeItem(`NEW${items.length}AAAA`.slice(0, 8), found);
        items.push(saved);
        return [saved];
      }
    }
    (globalThis as any).Zotero = {
      ...((globalThis as any).Zotero || {}),
      Prefs: { get: () => undefined, set: () => {} },
      DataDirectory: { dir: "/data" },
      Libraries: { userLibraryID: 1 },
      ItemTypes: { getName: () => "journalArticle" },
      Search,
      Translate: { Search: TranslateSearch },
      Items: {
        getAsync: async (ids: string[]) =>
          items.filter((i) => ids.includes(i.id)),
        get: (id: string) => ({
          isPDFAttachment: () => true,
          isAttachment: () => true,
          attachmentContentType: "application/pdf",
          deleted: false,
          key: id,
        }),
        getByLibraryAndKey: (_lib: number, key: string) =>
          items.find((i) => i.key === key) || false,
      },
      Collections: {
        getByLibraryAndKey: (_lib: number, key: string) =>
          key === "COLL0001" ? { id: 7, key } : false,
      },
    };
    require("../src/modules/serverPreferences").serverPreferences.isScopeEnabled =
      (s: string) => !!scopes[s];
    batch = require("../src/modules/identifierBatch");
    queueHandlers = require("../src/modules/pdfQueueHandlers");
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
    scopes = { metadata: true, import: true };
    lookupCalls = [];
    lookups = {
      "10.1000/new.one": { title: "A new paper", DOI: "10.1000/new.one" },
    };
    items = [
      makeItem(
        "HELDAAAA",
        { title: "Held with a PDF", DOI: "10.1000/held.pdf" },
        true,
      ),
      makeItem("HELDBBBB", {
        title: "Held, no PDF",
        DOI: "10.1000/held.nopdf",
      }),
      makeItem("HELDCCCC", { title: "Held by PMID", extra: "PMID: 12345678" }),
    ];
  });

  describe("readIdentifierList", function () {
    it("refuses an empty list, a non-list, and a list over the cap", function () {
      expect(() => batch.readIdentifierList([], 5)).to.throw(/non-empty list/);
      expect(() => batch.readIdentifierList("10.1/x", 5)).to.throw(
        /non-empty list/,
      );
      expect(() =>
        batch.readIdentifierList(new Array(6).fill("10.1000/x"), 5),
      ).to.throw(/at most 5/);
    });

    it("marks repeats, whatever form or case they come in", function () {
      const slots = batch.readIdentifierList(
        ["10.1000/ABC", "https://doi.org/10.1000/abc", "nonsense", "PMID: 123"],
        10,
      );
      expect(slots.map((s: any) => s.duplicateOf)).to.deep.equal([
        null,
        0,
        null,
        null,
      ]);
      expect(slots[2].parsed).to.equal(null);
      expect(slots[3].parsed).to.deep.equal({ type: "PMID", value: "123" });
    });
  });

  describe("check_identifiers", function () {
    it("answers held or not for each identifier, in order", async function () {
      const out = await batch.handleCheckIdentifiers({
        identifiers: [
          "10.1000/held.pdf",
          "10.1000/held.nopdf",
          "PMID: 12345678",
          "10.1000/not.held",
          "not an identifier",
          "https://doi.org/10.1000/HELD.PDF",
        ],
      });
      expect(out.checked).to.equal(6);
      expect(out.held).to.equal(4);
      expect(out.notHeld).to.equal(1);
      expect(out.notChecked).to.equal(1);
      const [a, b, c, d, e, f] = out.results;
      expect(a).to.include({ held: true, itemKey: "HELDAAAA", hasPdf: true });
      expect(a).to.not.have.property("pdfQueue");
      expect(b).to.include({
        held: true,
        itemKey: "HELDBBBB",
        hasPdf: false,
        pdfQueue: null,
      });
      expect(c).to.include({ held: true, itemKey: "HELDCCCC" });
      expect(d).to.deep.equal({ identifier: "10.1000/not.held", held: false });
      expect(e).to.include({ held: null, reason: "not_an_identifier" });
      expect(f).to.include({ held: true, itemKey: "HELDAAAA", duplicateOf: 0 });
    });

    it("never calls Zotero's lookup or writes anything", async function () {
      scopes = {};
      await batch.handleCheckIdentifiers({ identifiers: ["10.1000/new.one"] });
      expect(lookupCalls).to.deep.equal([]);
      expect(items.every((i) => i._saves === 0)).to.equal(true);
    });

    it("reports the queue state of a held paper waiting for its PDF", async function () {
      await queueHandlers.handleRequestPdf({ itemKeys: ["HELDBBBB"] });
      const out = await batch.handleCheckIdentifiers({
        identifiers: ["10.1000/held.nopdf"],
      });
      expect(out.results[0].pdfQueue).to.equal("queued");
    });

    it("keeps titles short", async function () {
      items.push(
        makeItem("LONGAAAA", { title: "T".repeat(500), DOI: "10.1000/long" }),
      );
      const out = await batch.handleCheckIdentifiers({
        identifiers: ["10.1000/long"],
      });
      expect(out.results[0].title.length).to.equal(120);
    });
  });

  describe("capture_references", function () {
    it("needs both write scopes", async function () {
      scopes = { metadata: true };
      let error: any;
      try {
        await batch.handleCaptureReferences({
          identifiers: ["10.1000/new.one"],
        });
      } catch (e) {
        error = e;
      }
      expect(error?.name).to.equal("WriteDisabledError");
    });

    it("takes at most 25 identifiers", async function () {
      let error: any;
      try {
        await batch.handleCaptureReferences({
          identifiers: Array.from({ length: 26 }, (_, i) => `10.1000/n${i}`),
        });
      } catch (e) {
        error = e;
      }
      expect(String(error?.message)).to.match(/at most 25/);
    });

    it("creates, reuses, and reports misses in one call without stopping", async function () {
      const out = await batch.handleCaptureReferences({
        identifiers: [
          "10.1000/new.one",
          "10.1000/held.nopdf",
          "10.1000/unknown",
          "garbage",
          "10.1000/NEW.ONE",
        ],
        collectionKey: "COLL0001",
        tags: ["run:test"],
      });
      expect(out.requested).to.equal(5);
      expect(out.created).to.equal(1);
      expect(out.alreadyInLibrary).to.equal(1);
      expect(out.notFound).to.equal(1);
      expect(out.failed).to.equal(1);
      const [made, held, missing, bad, repeat] = out.results;
      expect(made).to.include({
        outcome: "created",
        title: "A new paper",
        pdf: "queued",
      });
      expect(held).to.include({
        outcome: "already_in_library",
        itemKey: "HELDBBBB",
        pdf: "queued",
      });
      expect(missing).to.deep.equal({
        identifier: "10.1000/unknown",
        outcome: "not_found",
      });
      expect(bad.outcome).to.equal("not_an_identifier");
      expect(repeat).to.include({
        outcome: "duplicate_in_list",
        duplicateOf: 0,
        itemKey: made.itemKey,
      });

      // The repeat was not looked up a second time
      expect(
        lookupCalls.filter((c) => c.startsWith("10.1000/new.one")).length,
      ).to.equal(2);
      // The held item was filed and tagged
      const heldItem = items.find((i) => i.key === "HELDBBBB");
      expect(heldItem._tags).to.deep.equal(["run:test"]);
      expect(heldItem._collections).to.deep.equal([7]);
    });

    it("reports not_found when Zotero's lookup throws for an unknown identifier", async function () {
      const real = (globalThis as any).Zotero.Translate.Search;
      class Empty extends real {
        async translate() {
          throw new Error("No items returned from any translator");
        }
      }
      (globalThis as any).Zotero.Translate.Search = Empty;
      try {
        const out = await batch.handleCaptureReferences({
          identifiers: ["10.9999/no-such-doi"],
        });
        expect(out.results[0]).to.deep.equal({
          identifier: "10.9999/no-such-doi",
          outcome: "not_found",
        });
        expect(out.notFound).to.equal(1);
        expect(out.failed).to.equal(0);
      } finally {
        (globalThis as any).Zotero.Translate.Search = real;
      }
    });

    it("carries on after one lookup throws", async function () {
      const real = (globalThis as any).Zotero.Translate.Search;
      class Flaky extends real {
        async translate(options: any) {
          if ((this as any).id === "10.1000/boom")
            throw new Error("network down");
          return super.translate(options);
        }
      }
      (globalThis as any).Zotero.Translate.Search = Flaky;
      try {
        const out = await batch.handleCaptureReferences({
          identifiers: ["10.1000/boom", "10.1000/new.one"],
          requestPdf: false,
        });
        expect(out.results[0]).to.include({
          outcome: "error",
          error: "network down",
        });
        expect(out.results[1]).to.include({
          outcome: "created",
          pdf: "not_requested",
        });
      } finally {
        (globalThis as any).Zotero.Translate.Search = real;
      }
    });
  });

  describe("pdf_queue_status", function () {
    beforeEach(async function () {
      await queueHandlers.handleRequestPdf({ itemKeys: ["HELDBBBB"] });
    });

    it("gives counts alone when nothing is asked for", async function () {
      const out = await queueHandlers.handlePdfQueueStatus({});
      expect(out.counts.queued).to.equal(1);
      expect(out).to.not.have.property("entries");
    });

    it("lists entries for a filter or detail: true, up to the limit", async function () {
      for (const args of [
        { itemKeys: ["HELDBBBB"] },
        { status: "queued" },
        { detail: true },
      ]) {
        const out = await queueHandlers.handlePdfQueueStatus(args);
        expect(out.entries.map((e: any) => e.itemKey)).to.deep.equal([
          "HELDBBBB",
        ]);
        expect(out.matched).to.equal(1);
      }
      const none = await queueHandlers.handlePdfQueueStatus({
        status: "failed",
      });
      expect(none.entries).to.deep.equal([]);
    });
  });
});
