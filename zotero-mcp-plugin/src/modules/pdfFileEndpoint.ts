/**
 * The bytes of one PDF in the library, for the browser connector's on-page
 * card, which draws the first page as a thumbnail:
 *
 *   POST /connector/pdfFile  { pdfKey }
 *     -> { pdfKey, size, base64 }
 *
 * Zotero's connector server writes its responses as text, so the file goes
 * out as base64 in JSON. Only a PDF attachment in the user's own library is
 * answered for, by its exact key, and only up to MAX_PDF_BYTES: a thumbnail
 * isn't worth moving a 200 MB scan.
 */

import { looksLikePDF } from "./pdfQueue";
import { makeEndpoint } from "./pdfQueueEndpoints";

declare const Zotero: any;
declare const IOUtils: any;

const PATH = "/connector/pdfFile";
const PDF_CONTENT_TYPE = "application/pdf";
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

const json = (status: number, body: Record<string, any>) => [
  status,
  "application/json",
  JSON.stringify(body),
];

/** Base64 of a byte array, built in pieces so a large file doesn't overflow the stack. */
export function toBase64(bytes: Uint8Array): string {
  // A multiple of 3, so every piece but the last encodes without padding
  const CHUNK = 3 * 8192;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + CHUNK))));
  }
  return parts.join("");
}

export async function handlePdfFile(requestData: any): Promise<any> {
  const pdfKey = requestData?.data?.pdfKey;
  if (typeof pdfKey !== "string" || !/^[A-Z0-9]{8}$/.test(pdfKey)) {
    return json(400, { error: "PDF_KEY_REQUIRED" });
  }
  const item = Zotero.Items.getByLibraryAndKey(
    Zotero.Libraries.userLibraryID,
    pdfKey,
  );
  if (!item || item.deleted) return json(404, { error: "ITEM_NOT_FOUND" });
  if (
    !item.isAttachment?.() ||
    item.attachmentContentType !== PDF_CONTENT_TYPE
  ) {
    return json(400, { error: "NOT_A_PDF" });
  }
  const path = await item.getFilePathAsync();
  if (!path) return json(404, { error: "FILE_NOT_FOUND" });

  const { size } = await IOUtils.stat(path);
  if (size > MAX_PDF_BYTES) return json(400, { error: "TOO_LARGE", size });

  const bytes: Uint8Array = await IOUtils.read(path);
  if (!looksLikePDF(bytes)) return json(400, { error: "NOT_A_PDF" });
  return json(200, { pdfKey, size: bytes.length, base64: toBase64(bytes) });
}

export function registerPdfFileEndpoint(): void {
  Zotero.Server.Endpoints[PATH] = makeEndpoint(handlePdfFile, [
    "application/json",
  ]);
}

export function unregisterPdfFileEndpoint(): void {
  const endpoints = Zotero.Server?.Endpoints;
  if (endpoints) delete endpoints[PATH];
}
