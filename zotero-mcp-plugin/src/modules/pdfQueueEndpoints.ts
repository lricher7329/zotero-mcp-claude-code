/**
 * Endpoints the browser connector calls to work the PDF queue.
 *
 * They are registered on Zotero's own connector server (port 23119), the
 * channel the connector already uses, rather than on the MCP port:
 *
 *   POST /connector/pdfQueue/next    -> { entry } (entry is null when empty)
 *   POST /connector/pdfQueue/attach  body = PDF bytes, X-Metadata = { itemKey, url }
 *   POST /connector/pdfQueue/fail    { itemKey, reason, retry?, countAttempt? }
 *
 * attach and fail only act on an entry this server handed out through
 * `next` and that is still claimed, so a caller can't attach a file to an
 * arbitrary item.
 */

import { getPdfQueue, looksLikePDF } from "./pdfQueue";
import { itemHasPDF } from "./pdfQueueHandlers";

declare const Zotero: any;
declare const IOUtils: any;

const PATHS = {
  next: "/connector/pdfQueue/next",
  attach: "/connector/pdfQueue/attach",
  fail: "/connector/pdfQueue/fail",
};

const json = (status: number, body: Record<string, any>) => [
  status,
  "application/json",
  JSON.stringify(body),
];

function getItem(itemKey: string): any {
  return Zotero.Items.getByLibraryAndKey(
    Zotero.Libraries.userLibraryID,
    itemKey,
  );
}

async function handleNext(): Promise<any> {
  const queue = getPdfQueue();
  // Skip entries whose item has gone or has gained a PDF since it was queued
  for (let i = 0; i < 50; i++) {
    const entry = await queue.claimNext();
    if (!entry) return json(200, { entry: null });
    const item = getItem(entry.itemKey);
    if (!item || item.deleted) {
      await queue.fail(entry.itemKey, "Item no longer exists", {
        retry: false,
      });
      continue;
    }
    if (itemHasPDF(item)) {
      await queue.complete(entry.itemKey);
      continue;
    }
    return json(200, {
      entry: {
        itemKey: entry.itemKey,
        title: entry.title,
        DOI: entry.doi,
        pmid: entry.pmid,
        url: entry.url,
        attempts: entry.attempts,
      },
    });
  }
  return json(200, { entry: null });
}

async function handleAttach(requestData: any): Promise<any> {
  if (!requestData.headers["X-Metadata"]) {
    return json(400, { error: "METADATA_NOT_PROVIDED" });
  }
  let metadata: any;
  try {
    metadata = JSON.parse(requestData.headers["X-Metadata"]);
  } catch (_e) {
    return json(400, { error: "METADATA_INVALID" });
  }
  const queue = getPdfQueue();
  const entry = await queue.getClaimed(metadata.itemKey);
  if (!entry) return json(409, { error: "NOT_CLAIMED" });
  if (!/^https?:\/\//i.test(metadata.url || "")) {
    return json(400, { error: "URL_INVALID" });
  }

  const item = getItem(entry.itemKey);
  if (!item || item.deleted) {
    await queue.fail(entry.itemKey, "Item no longer exists", { retry: false });
    return json(404, { error: "ITEM_NOT_FOUND" });
  }
  if (itemHasPDF(item)) {
    await queue.complete(entry.itemKey);
    return json(200, { status: "already_has_pdf" });
  }
  if (!Zotero.Libraries.get(item.libraryID).filesEditable) {
    await queue.fail(entry.itemKey, "Library files are not editable", {
      retry: false,
    });
    return json(403, { error: "FILES_NOT_EDITABLE" });
  }

  let attachment: any;
  try {
    attachment = await Zotero.Attachments.importFromNetworkStream({
      url: metadata.url,
      parentItemID: item.id,
      title: "Full Text PDF",
      contentType: "application/pdf",
      stream: requestData.data,
      byteCount: requestData.headers["Content-Length"],
    });
    // The connector checks the type too, but this is the last gate before
    // a file lands in the library: publishers answer some PDF URLs with
    // an HTML login or challenge page.
    const path = await attachment.getFilePathAsync();
    const head = path ? await IOUtils.read(path, { maxBytes: 5 }) : null;
    if (!looksLikePDF(head)) {
      await attachment.eraseTx();
      const status = await queue.fail(
        entry.itemKey,
        "Downloaded file was not a PDF",
      );
      return json(400, { error: "NOT_A_PDF", status });
    }
  } catch (e: any) {
    ztoolkit.log(
      `[PdfQueue] Attach failed for ${entry.itemKey}: ${e}`,
      "error",
    );
    const status = await queue.fail(
      entry.itemKey,
      `Attach failed: ${e?.message || e}`,
    );
    return json(500, { error: "ATTACH_FAILED", status });
  }

  await queue.complete(entry.itemKey);
  return json(201, { status: "done", attachmentKey: attachment.key });
}

async function handleFail(requestData: any): Promise<any> {
  const data = requestData.data || {};
  const queue = getPdfQueue();
  const entry = await queue.getClaimed(data.itemKey);
  if (!entry) return json(409, { error: "NOT_CLAIMED" });
  const status = await queue.fail(
    entry.itemKey,
    data.reason || "Unknown error",
    {
      retry: data.retry !== false,
      countAttempt: data.countAttempt !== false,
    },
  );
  return json(200, { status });
}

export function makeEndpoint(
  handler: (requestData: any) => Promise<any>,
  dataTypes: string[],
): any {
  const Endpoint = function () {} as any;
  Endpoint.prototype = {
    supportedMethods: ["POST"],
    supportedDataTypes: dataTypes,
    permitBookmarklet: false,
    init: async function (requestData: any) {
      try {
        return await handler(requestData);
      } catch (e: any) {
        ztoolkit.log(`[PdfQueue] Endpoint error: ${e}`, "error");
        return json(500, { error: "INTERNAL_ERROR" });
      }
    },
  };
  return Endpoint;
}

export function registerPdfQueueEndpoints(): void {
  const endpoints = Zotero.Server.Endpoints;
  endpoints[PATHS.next] = makeEndpoint(handleNext, ["application/json"]);
  endpoints[PATHS.attach] = makeEndpoint(handleAttach, ["*"]);
  endpoints[PATHS.fail] = makeEndpoint(handleFail, ["application/json"]);
  ztoolkit.log("[PdfQueue] Connector endpoints registered");
}

export function unregisterPdfQueueEndpoints(): void {
  const endpoints = Zotero.Server?.Endpoints;
  if (!endpoints) return;
  for (const path of Object.values(PATHS)) delete endpoints[path];
}
