/**
 * Endpoints behind the browser connector's on-page panel, on Zotero's own
 * connector server (port 23119) like the queue endpoints:
 *
 *   POST /connector/libraryStatus     { doi?, pmid? }
 *     -> { inLibrary: false }
 *     -> { inLibrary: true, itemKey, title, hasPDF, pdfKey, queueStatus, lastError }
 *   POST /connector/pdfQueue/request  { itemKey }
 *     -> { outcome, reason? }   (the same checks as the request_pdf tool)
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
  return json(200, {
    inLibrary: true,
    itemKey: item.key,
    title: String(item.getField("title") || "").slice(0, 300),
    hasPDF,
    pdfKey: hasPDF ? itemPDFKey(item) : null,
    queueStatus: live ? entry.status : null,
    lastError: live ? entry.lastError : null,
  });
}

export async function handleQueueRequest(requestData: any): Promise<any> {
  const itemKey = requestData?.data?.itemKey;
  if (typeof itemKey !== "string") {
    return json(400, { error: "ITEM_KEY_REQUIRED" });
  }
  try {
    const { results } = await handleRequestPdf({ itemKeys: [itemKey] });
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

export function registerLibraryStatusEndpoints(): void {
  const endpoints = Zotero.Server.Endpoints;
  endpoints[PATHS.status] = makeEndpoint(handleLibraryStatus, [
    "application/json",
  ]);
  endpoints[PATHS.request] = makeEndpoint(handleQueueRequest, [
    "application/json",
  ]);
}

export function unregisterLibraryStatusEndpoints(): void {
  const endpoints = Zotero.Server?.Endpoints;
  if (!endpoints) return;
  for (const path of Object.values(PATHS)) delete endpoints[path];
}
