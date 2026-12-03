/**
 * Tests for the endpoint that hands one library PDF to the connector's card.
 */

import { expect } from "chai";
import {
  MAX_PDF_BYTES,
  handlePdfFile,
  toBase64,
} from "../src/modules/pdfFileEndpoint";

describe("PDF file endpoint", function () {
  let saved: Record<string, any>;
  let files: Record<string, Uint8Array>;
  let sizes: Record<string, number>;
  let attachments: any[];

  const pdfBytes = (extra = 0) => {
    const bytes = new Uint8Array(8 + extra);
    bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    for (let i = 8; i < bytes.length; i++) bytes[i] = i % 256;
    return bytes;
  };

  const attachment = (key: string, more: Record<string, any> = {}) => ({
    key,
    deleted: false,
    isAttachment: () => true,
    attachmentContentType: "application/pdf",
    getFilePathAsync: async () => `/storage/${key}/paper.pdf`,
    ...more,
  });

  const call = async (data: any) => {
    const [code, type, body] = await handlePdfFile({ data });
    expect(type).to.equal("application/json");
    return { code, body: JSON.parse(body) };
  };

  before(function () {
    saved = {
      Zotero: (globalThis as any).Zotero,
      IOUtils: (globalThis as any).IOUtils,
    };
    (globalThis as any).ztoolkit = { log: () => {} };
    (globalThis as any).IOUtils = {
      stat: async (path: string) => ({
        size: sizes[path] ?? files[path].length,
      }),
      read: async (path: string) => files[path],
    };
    (globalThis as any).Zotero = {
      ...((globalThis as any).Zotero || {}),
      Libraries: { userLibraryID: 1 },
      Items: {
        getByLibraryAndKey: (_lib: number, key: string) =>
          attachments.find((a) => a.key === key) || false,
      },
    };
  });

  after(function () {
    Object.assign(globalThis as any, saved);
  });

  beforeEach(function () {
    files = { "/storage/PDFKEY01/paper.pdf": pdfBytes(100000) };
    sizes = {};
    attachments = [attachment("PDFKEY01")];
  });

  it("encodes bytes of any length as base64", function () {
    for (const length of [0, 1, 2, 3, 24575, 24576, 24577, 70000]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 7) % 256);
      expect(toBase64(bytes)).to.equal(Buffer.from(bytes).toString("base64"));
    }
  });

  it("returns the PDF's bytes", async function () {
    const { code, body } = await call({ pdfKey: "PDFKEY01" });
    expect(code).to.equal(200);
    expect(body.size).to.equal(100008);
    expect(Buffer.from(body.base64, "base64")).to.deep.equal(
      Buffer.from(files["/storage/PDFKEY01/paper.pdf"]),
    );
  });

  it("refuses a missing or malformed key", async function () {
    expect((await call({})).code).to.equal(400);
    expect((await call({ pdfKey: "../../etc" })).code).to.equal(400);
    expect((await call({ pdfKey: "NOSUCH01" })).code).to.equal(404);
  });

  it("refuses an item in the trash", async function () {
    attachments = [attachment("PDFKEY01", { deleted: true })];
    expect((await call({ pdfKey: "PDFKEY01" })).code).to.equal(404);
  });

  it("refuses anything that isn't a PDF attachment", async function () {
    attachments = [
      attachment("SNAPSHOT", { attachmentContentType: "text/html" }),
      attachment("REGULAR1", { isAttachment: () => false }),
    ];
    expect((await call({ pdfKey: "SNAPSHOT" })).body.error).to.equal(
      "NOT_A_PDF",
    );
    expect((await call({ pdfKey: "REGULAR1" })).body.error).to.equal(
      "NOT_A_PDF",
    );
  });

  it("refuses a file whose content isn't a PDF", async function () {
    files["/storage/PDFKEY01/paper.pdf"] = new Uint8Array([60, 104, 116, 109]);
    expect((await call({ pdfKey: "PDFKEY01" })).body.error).to.equal(
      "NOT_A_PDF",
    );
  });

  it("says so when the file isn't on this computer", async function () {
    attachments = [
      attachment("PDFKEY01", { getFilePathAsync: async () => false }),
    ];
    const { code, body } = await call({ pdfKey: "PDFKEY01" });
    expect(code).to.equal(404);
    expect(body.error).to.equal("FILE_NOT_FOUND");
  });

  it("refuses a file over the size limit without reading it", async function () {
    sizes["/storage/PDFKEY01/paper.pdf"] = MAX_PDF_BYTES + 1;
    let read = false;
    const realRead = (globalThis as any).IOUtils.read;
    (globalThis as any).IOUtils.read = async () => {
      read = true;
      return new Uint8Array();
    };
    try {
      const { code, body } = await call({ pdfKey: "PDFKEY01" });
      expect(code).to.equal(400);
      expect(body.error).to.equal("TOO_LARGE");
      expect(read).to.equal(false);
    } finally {
      (globalThis as any).IOUtils.read = realRead;
    }
  });
});
