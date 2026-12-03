/**
 * Endpoints behind the browser connector's on-page panel, on Zotero's own
 * connector server (port 23119) like the queue endpoints:
 *
 *   POST /connector/libraryStatus     { doi?, pmid? }
 *     -> { inLibrary: false }
 *     -> { inLibrary: true, itemKey, title, hasPDF, pdfKey, queueStatus, lastError,
 *          queuePosition, queueWaiting }   (the last two only while queued)
 *   POST /connector/pdfQueue/request  { itemKey }
 *     -> { outcome, reason? }   (the same checks as the request_pdf tool; a
 *                                request made here goes to the front of the queue)
 *   POST /connector/openItem          { itemKey, what: "pdf" | "item" }
 *     -> { opened }   (opens a PDF in the reader, or selects an item, and
 *                      brings Zotero to the front)
 *
 * libraryStatus only reads, and only answers for an exact DOI or PMID, so
 * it can't be used to browse the library. The request needs the `import`
 * write scope, as request_pdf does.
 */

import { extractDOI, getPdfQueue } from "./pdfQueue";
import { handleRequestPdf, itemHasPDF, itemPDFKey } from "./pdfQueueHandlers";
import { findExisting } from "./libraryLookup";
import { makeEndpoint } from "./pdfQueueEndpoints";

declare const Zotero: any;

const PATHS = {
  status: "/connector/libraryStatus",
  request: "/connector/pdfQueue/request",
  open: "/connector/openItem",
};

const json = (status: number, body: Record<string, any>) => [
  status,
  "application/json",
  JSON.stringify(body),
];

export async function handleLibraryStatus(requestData: any): Promise<any> {
  const data = requestData?.data || {};
  const doi = extractDOI(data.doi, null);
  const pmid =
    typeof data.pmid === "string" && /^\d{1,9}$/.test(data.pmid.trim())
      ? data.pmid.trim()
      : null;
  if (!doi && !pmid) return json(400, { error: "IDENTIFIER_REQUIRED" });

  const item = await findExisting(doi, pmid);
  if (!item) return json(200, { inLibrary: false });

  const hasPDF = itemHasPDF(item);
  const [entry] = await getPdfQueue().list({ itemKeys: [item.key] });
  // A finished or failed entry says nothing once the item has its PDF
  const live = entry && !hasPDF;
  const place =
    live && entry.status === "queued"
      ? await getPdfQueue().position(item.key)
      : null;
  return json(200, {
    inLibrary: true,
    itemKey: item.key,
    title: String(item.getField("title") || "").slice(0, 300),
    hasPDF,
    pdfKey: hasPDF ? itemPDFKey(item) : null,
    queueStatus: live ? entry.status : null,
    lastError: live ? entry.lastError : null,
    queuePosition: place ? place.position : null,
    queueWaiting: place ? place.waiting : null,
  });
}

export async function handleQueueRequest(requestData: any): Promise<any> {
  const itemKey = requestData?.data?.itemKey;
  if (typeof itemKey !== "string") {
    return json(400, { error: "ITEM_KEY_REQUIRED" });
  }
  try {
    // This endpoint is the browser card's Get PDF button: a person asked
    const { results } = await handleRequestPdf(
      { itemKeys: [itemKey] },
      { priority: true },
    );
    const { outcome, reason } = results[0];
    return json(200, { outcome, reason: reason || null });
  } catch (e: any) {
    if (e?.name === "WriteDisabledError") {
      return json(403, { error: "IMPORT_SCOPE_DISABLED" });
    }
    if (e?.name === "PdfQueueFullError") {
      return json(429, { error: "QUEUE_FULL" });
    }
    throw e;
  }
}

export async function handleOpenItem(requestData: any): Promise<any> {
  const data = requestData?.data || {};
  if (typeof data.itemKey !== "string" || !/^[A-Z0-9]{8}$/.test(data.itemKey)) {
    return json(400, { error: "ITEM_KEY_REQUIRED" });
  }
  const item = Zotero.Items.getByLibraryAndKey(
    Zotero.Libraries.userLibraryID,
    data.itemKey,
  );
  if (!item || item.deleted) return json(404, { error: "ITEM_NOT_FOUND" });

  if (data.what === "pdf") {
    if (!item.isAttachment?.())
      return json(400, { error: "NOT_AN_ATTACHMENT" });
    await Zotero.Reader.open(item.id);
  } else {
    const pane = Zotero.getActiveZoteroPane?.();
    if (!pane) return json(503, { error: "NO_WINDOW" });
    await pane.selectItem(item.id);
    Zotero.getMainWindow?.()?.focus();
  }
  // Bring Zotero in front of the browser
  try {
    Zotero.Utilities.Internal.activate();
  } catch {
    // Not available on this platform or version; the window still changed
  }
  return json(200, { opened: true });
}

export function registerLibraryStatusEndpoints(): void {
  const endpoints = Zotero.Server.Endpoints;
  endpoints[PATHS.status] = makeEndpoint(handleLibraryStatus, [
    "application/json",
  ]);
  endpoints[PATHS.request] = makeEndpoint(handleQueueRequest, [
    "application/json",
  ]);
  endpoints[PATHS.open] = makeEndpoint(handleOpenItem, ["application/json"]);
}

export function unregisterLibraryStatusEndpoints(): void {
  const endpoints = Zotero.Server?.Endpoints;
  if (!endpoints) return;
  for (const path of Object.values(PATHS)) delete endpoints[path];
}
