/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Tests for the PDF queue core and the request_pdf handler.
 *
 * The queue takes an injected store and clock, so no Zotero globals are
 * needed for it. The handler tests mock only the Zotero calls it makes.
 */

import { expect } from "chai";
import {
  CLAIM_TIMEOUT_MS,
  MAX_ATTEMPTS,
  MAX_PENDING,
  PdfQueue,
  PdfQueueEntry,
  RETENTION_MS,
  extractDOI,
  extractPMID,
  looksLikePDF,
} from "../src/modules/pdfQueue";

function makeQueue() {
  let saved: PdfQueueEntry[] = [];
  let clock = Date.parse("2026-12-02T12:00:00Z");
  const store = {
    load: async () => JSON.parse(JSON.stringify(saved)),
    save: async (entries: PdfQueueEntry[]) => {
      saved = JSON.parse(JSON.stringify(entries));
    },
  };
  return {
    queue: new PdfQueue(store, () => clock),
    reopen: () => new PdfQueue(store, () => clock),
    advance: (ms: number) => {
      clock += ms;
    },
    saved: () => saved,
  };
}

const candidate = (itemKey: string) => ({
  itemKey,
  title: `Paper ${itemKey}`,
  doi: "10.1000/example",
  pmid: null,
  url: null,
});

describe("PDF queue", function () {
  describe("PdfQueue", function () {
    it("queues an item once and reports a repeat as already queued", async function () {
      const { queue, saved } = makeQueue();
      expect(await queue.enqueue(candidate("AAAAAAAA"))).to.equal("queued");
      expect(await queue.enqueue(candidate("AAAAAAAA"))).to.equal(
        "already_queued",
      );
      expect(saved()).to.have.length(1);
    });

    it("hands out the oldest queued entry first and counts the attempt", async function () {
      const { queue, advance } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      advance(1000);
      await queue.enqueue(candidate("BBBBBBBB"));
      const first = await queue.claimNext();
      expect(first?.itemKey).to.equal("AAAAAAAA");
      expect(first?.status).to.equal("fetching");
      expect(first?.attempts).to.equal(1);
      expect((await queue.claimNext())?.itemKey).to.equal("BBBBBBBB");
      expect(await queue.claimNext()).to.equal(null);
    });

    it("fetches a person's request before the ones agents made earlier", async function () {
      const { queue, advance } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      advance(1000);
      await queue.enqueue(candidate("BBBBBBBB"));
      advance(1000);
      await queue.enqueue(candidate("CCCCCCCC"), { priority: true });
      expect(await queue.position("CCCCCCCC")).to.deep.equal({
        position: 1,
        waiting: 3,
      });
      expect(await queue.position("BBBBBBBB")).to.deep.equal({
        position: 3,
        waiting: 3,
      });
      expect((await queue.claimNext())?.itemKey).to.equal("CCCCCCCC");
      expect(await queue.position("CCCCCCCC")).to.equal(null);
      expect((await queue.claimNext())?.itemKey).to.equal("AAAAAAAA");
    });

    it("moves a waiting item up when a person asks for it", async function () {
      const { queue, advance } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      advance(1000);
      await queue.enqueue(candidate("BBBBBBBB"));
      expect(
        await queue.enqueue(candidate("BBBBBBBB"), { priority: true }),
      ).to.equal("already_queued");
      expect((await queue.position("BBBBBBBB"))?.position).to.equal(1);
      // Asking again without it doesn't send the item back
      await queue.enqueue(candidate("BBBBBBBB"));
      expect((await queue.claimNext())?.itemKey).to.equal("BBBBBBBB");
    });

    it("reads a queue file written before priority existed", async function () {
      const { queue, advance } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      advance(1000);
      await queue.enqueue(candidate("BBBBBBBB"));
      const [first] = await queue.list({ itemKeys: ["AAAAAAAA"] });
      expect(first.priority).to.equal(false);
      expect((await queue.claimNext())?.itemKey).to.equal("AAAAAAAA");
    });

    it("tries an untried entry before retrying one that failed", async function () {
      const { queue, advance } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      advance(1000);
      await queue.enqueue(candidate("BBBBBBBB"));
      await queue.claimNext();
      await queue.fail("AAAAAAAA", "No PDF link");
      expect((await queue.claimNext())?.itemKey).to.equal("BBBBBBBB");
      expect((await queue.claimNext())?.itemKey).to.equal("AAAAAAAA");
    });

    it("persists across a restart", async function () {
      const { queue, reopen } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      expect((await reopen().claimNext())?.itemKey).to.equal("AAAAAAAA");
    });

    it("marks an entry done and no longer hands it out", async function () {
      const { queue } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      await queue.claimNext();
      expect(await queue.complete("AAAAAAAA")).to.equal(true);
      expect(await queue.claimNext()).to.equal(null);
      expect((await queue.counts()).done).to.equal(1);
    });

    it(`retries a failure until ${MAX_ATTEMPTS} attempts, then marks it failed`, async function () {
      const { queue } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      for (let i = 1; i < MAX_ATTEMPTS; i++) {
        await queue.claimNext();
        expect(await queue.fail("AAAAAAAA", "HTTP 403")).to.equal("queued");
      }
      await queue.claimNext();
      expect(await queue.fail("AAAAAAAA", "HTTP 403")).to.equal("failed");
      expect(await queue.claimNext()).to.equal(null);
      const [entry] = await queue.list();
      expect(entry.lastError).to.equal("HTTP 403");
      expect(entry.attempts).to.equal(MAX_ATTEMPTS);
    });

    it("fails at once when the caller says there is nothing more to try", async function () {
      const { queue } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      await queue.claimNext();
      expect(
        await queue.fail("AAAAAAAA", "No PDF link on publisher page", {
          retry: false,
        }),
      ).to.equal("failed");
    });

    it("does not spend an attempt on an expired proxy sign-in", async function () {
      const { queue } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
        await queue.claimNext();
        expect(
          await queue.fail("AAAAAAAA", "Proxy sign-in needed", {
            countAttempt: false,
          }),
        ).to.equal("queued");
      }
      expect((await queue.list())[0].attempts).to.equal(0);
    });

    it("requeues a finished or failed item with a fresh attempt count", async function () {
      const { queue } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      await queue.claimNext();
      await queue.fail("AAAAAAAA", "x", { retry: false });
      expect(await queue.enqueue(candidate("AAAAAAAA"))).to.equal("requeued");
      const [entry] = await queue.list();
      expect(entry.status).to.equal("queued");
      expect(entry.attempts).to.equal(0);
      expect(entry.lastError).to.equal(null);
    });

    it("releases a claim the browser never reported on", async function () {
      const { queue, advance } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      await queue.claimNext();
      advance(CLAIM_TIMEOUT_MS - 1000);
      expect(await queue.claimNext()).to.equal(null);
      advance(2000);
      const again = await queue.claimNext();
      expect(again?.itemKey).to.equal("AAAAAAAA");
      expect(again?.attempts).to.equal(2);
    });

    it("only lets a claimed entry be reported on", async function () {
      const { queue } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      expect(await queue.getClaimed("AAAAAAAA")).to.equal(null);
      await queue.claimNext();
      expect((await queue.getClaimed("AAAAAAAA"))?.itemKey).to.equal(
        "AAAAAAAA",
      );
      expect(await queue.getClaimed("ZZZZZZZZ")).to.equal(null);
    });

    it("drops finished entries after the retention period, keeps pending ones", async function () {
      const { queue, advance } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      await queue.claimNext();
      await queue.complete("AAAAAAAA");
      await queue.enqueue(candidate("BBBBBBBB"));
      advance(RETENTION_MS + 1000);
      expect((await queue.list()).map((e) => e.itemKey)).to.deep.equal([
        "BBBBBBBB",
      ]);
    });

    it("refuses new items when the pending limit is reached", async function () {
      const { queue } = makeQueue();
      for (let i = 0; i < MAX_PENDING; i++) {
        await queue.enqueue(candidate(String(i).padStart(8, "0")));
      }
      let error: any;
      try {
        await queue.enqueue(candidate("OVERFLOW"));
      } catch (e) {
        error = e;
      }
      expect(error?.name).to.equal("PdfQueueFullError");
    });

    it("filters the list by status and item keys", async function () {
      const { queue } = makeQueue();
      await queue.enqueue(candidate("AAAAAAAA"));
      await queue.enqueue(candidate("BBBBBBBB"));
      await queue.claimNext();
      expect(
        (await queue.list({ status: "fetching" })).map((e) => e.itemKey),
      ).to.deep.equal(["AAAAAAAA"]);
      expect((await queue.list({ itemKeys: ["BBBBBBBB"] })).length).to.equal(1);
      expect(await queue.counts()).to.deep.equal({
        queued: 1,
        fetching: 1,
        done: 0,
        failed: 0,
      });
    });
  });

  describe("PDF queue identifier helpers", function () {
    it("extracts a DOI from the field, a resolver URL, or Extra", function () {
      expect(extractDOI("10.2337/diacare.8.5.491", "")).to.equal(
        "10.2337/diacare.8.5.491",
      );
      expect(
        extractDOI("https://doi.org/10.2337/diacare.8.5.491", ""),
      ).to.equal("10.2337/diacare.8.5.491");
      expect(
        extractDOI("", "PMID: 4053936\nDOI: 10.2337/diacare.8.5.491"),
      ).to.equal("10.2337/diacare.8.5.491");
      expect(extractDOI("", "PMID: 4053936")).to.equal(null);
      expect(extractDOI("not a doi", "")).to.equal(null);
      expect(extractDOI(undefined, undefined)).to.equal(null);
    });

    it("extracts a PMID from Extra", function () {
      expect(extractPMID("PMID: 4053936\nPMCID: PMC1")).to.equal("4053936");
      expect(extractPMID("PMCID: PMC123")).to.equal(null);
      expect(extractPMID(undefined)).to.equal(null);
    });

    it("recognises the PDF signature", function () {
      const bytes = (s: string) =>
        new Uint8Array([...s].map((c) => c.charCodeAt(0)));
      expect(looksLikePDF(bytes("%PDF-1.7"))).to.equal(true);
      expect(looksLikePDF(bytes("<!DOCTYPE html>"))).to.equal(false);
      expect(looksLikePDF(bytes("%PD"))).to.equal(false);
      expect(looksLikePDF(null)).to.equal(false);
    });
  });

  describe("request_pdf handler", function () {
    // Items the mocked library knows about
    const library: Record<string, any> = {};
    const makeItem = (
      key: string,
      fields: Record<string, string>,
      opts: any = {},
    ) => ({
      key,
      id: key,
      isRegularItem: () => opts.regular !== false,
      getField: (f: string) => fields[f] || "",
      getAttachments: () => opts.attachments || [],
    });
    let scopes: Record<string, boolean>;
    let handleRequestPdf: (args: any) => Promise<any>;
    let queueFile: any;

    before(function () {
      (globalThis as any).ztoolkit = { log: () => {} };
      (globalThis as any).PathUtils = { join: (...p: string[]) => p.join("/") };
      (globalThis as any).IOUtils = {
        exists: async () => queueFile !== undefined,
        readJSON: async () => queueFile,
        writeJSON: async (_p: string, data: any) => {
          queueFile = JSON.parse(JSON.stringify(data));
        },
      };
      (globalThis as any).Zotero = {
        ...((globalThis as any).Zotero || {}),
        Prefs: { get: () => undefined, set: () => {} },
        DataDirectory: { dir: "/data" },
        Libraries: { userLibraryID: 1 },
        Items: {
          getByLibraryAndKey: (_lib: number, key: string) =>
            library[key] || false,
          get: (id: string) => library[id],
        },
      };
      const prefs = require("../src/modules/serverPreferences");
      prefs.serverPreferences.isScopeEnabled = (s: string) => !!scopes[s];
      handleRequestPdf =
        require("../src/modules/pdfQueueHandlers").handleRequestPdf;

      library.PDFATT01 = {
        attachmentContentType: "application/pdf",
        deleted: false,
      };
      library.TRASHED1 = {
        attachmentContentType: "application/pdf",
        deleted: true,
      };
      library.WITHDOI1 = makeItem("WITHDOI1", { title: "A", DOI: "10.1000/a" });
      library.NODOI001 = makeItem("NODOI001", {
        title: "B",
        extra: "PMID: 4053936",
      });
      library.HASPDF01 = makeItem(
        "HASPDF01",
        { DOI: "10.1000/c" },
        { attachments: ["PDFATT01"] },
      );
      library.TRASHPDF = makeItem(
        "TRASHPDF",
        { DOI: "10.1000/d" },
        { attachments: ["TRASHED1"] },
      );
      library.NOTE0001 = makeItem("NOTE0001", {}, { regular: false });
    });

    beforeEach(function () {
      scopes = { import: true };
    });

    it("refuses when the import scope is off", async function () {
      scopes = {};
      let error: any;
      try {
        await handleRequestPdf({ itemKeys: ["WITHDOI1"] });
      } catch (e) {
        error = e;
      }
      expect(error?.name).to.equal("WriteDisabledError");
    });

    it("queues eligible items and explains each refusal", async function () {
      const result = await handleRequestPdf({
        itemKeys: [
          "WITHDOI1",
          "NODOI001",
          "HASPDF01",
          "TRASHPDF",
          "NOTE0001",
          "MISSING1",
          "bad",
        ],
      });
      const byKey = Object.fromEntries(
        result.results.map((r: any) => [r.itemKey, r]),
      );
      expect(byKey.WITHDOI1.outcome).to.equal("queued");
      expect(byKey.NODOI001.reason).to.equal("no_doi");
      expect(byKey.NODOI001.pmid).to.equal("4053936");
      expect(byKey.HASPDF01.reason).to.equal("already_has_pdf");
      // A PDF in the trash doesn't count as having one
      expect(byKey.TRASHPDF.outcome).to.equal("queued");
      expect(byKey.NOTE0001.reason).to.equal("not_a_regular_item");
      expect(byKey.MISSING1.outcome).to.equal("error");
      expect(byKey.bad.outcome).to.equal("error");
      expect(result.accepted).to.equal(2);
      expect(result.refused).to.equal(5);
      expect(queueFile.entries.map((e: any) => e.itemKey)).to.have.members([
        "WITHDOI1",
        "TRASHPDF",
      ]);
    });

    it("reports a repeat request as already queued", async function () {
      const result = await handleRequestPdf({ itemKeys: ["WITHDOI1"] });
      expect(result.results[0].outcome).to.equal("already_queued");
    });

    it("gives priority only when the caller is the browser card", async function () {
      const entry = () =>
        queueFile.entries.find((e: any) => e.itemKey === "WITHDOI1");
      expect(entry().priority).to.equal(false);
      // What an agent sends in the tool's arguments is ignored
      await handleRequestPdf({ itemKeys: ["WITHDOI1"], priority: true });
      expect(entry().priority).to.equal(false);
      await handleRequestPdf({ itemKeys: ["WITHDOI1"] }, { priority: true });
      expect(entry().priority).to.equal(true);
    });

    it("rejects an empty request and an oversized batch", async function () {
      for (const args of [
        {},
        { itemKeys: [] },
        { itemKeys: new Array(101).fill("WITHDOI1") },
      ]) {
        let error: any;
        try {
          await handleRequestPdf(args);
        } catch (e) {
          error = e;
        }
        expect(error, JSON.stringify(args).slice(0, 40)).to.be.an("error");
      }
    });
  });
});
