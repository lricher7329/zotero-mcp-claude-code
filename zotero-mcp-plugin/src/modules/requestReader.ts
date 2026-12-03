/**
 * Puts an HTTP request together from the bytes that arrive on the socket.
 *
 * The request is kept as bytes until it is complete and decoded once. Reading
 * through a character converter stream instead goes wrong: the converter
 * buffers bytes of its own, so the socket can look empty while part of the
 * body is still unread, and a multi-byte character can be split across reads.
 *
 * Pure, so it can be tested without Zotero.
 */

const HEADER_END = [13, 10, 13, 10]; // \r\n\r\n
const HEADER_READ_SIZE = 4096;

export class RequestAssembler {
  private bytes: Uint8Array;
  private length = 0;
  private headerEnd = -1;
  private declaredLength = 0;

  constructor(private readonly maxBytes: number) {
    this.bytes = new Uint8Array(8192);
  }

  /** Bytes received so far. */
  get totalBytes(): number {
    return this.length;
  }

  get headersComplete(): boolean {
    return this.headerEnd !== -1;
  }

  /** The Content-Length header, or 0 when there is none. */
  get contentLength(): number {
    return this.declaredLength;
  }

  /** True when the declared body is larger than this reader accepts. */
  get tooLarge(): boolean {
    return this.declaredLength > this.maxBytes;
  }

  private get bodyBytes(): number {
    return this.headersComplete ? this.length - (this.headerEnd + 4) : 0;
  }

  /** True once the headers and the whole declared body have arrived. */
  get complete(): boolean {
    return this.headersComplete && this.bodyBytes >= this.declaredLength;
  }

  /** How many more bytes to ask the socket for. 0 means stop reading. */
  get wanted(): number {
    if (this.complete || this.tooLarge) return 0;
    if (!this.headersComplete) {
      return Math.max(
        0,
        Math.min(HEADER_READ_SIZE, this.maxBytes - this.length),
      );
    }
    return this.declaredLength - this.bodyBytes;
  }

  push(chunk: ArrayLike<number>): void {
    if (!chunk.length) return;
    const needed = this.length + chunk.length;
    if (needed > this.bytes.length) {
      const grown = new Uint8Array(Math.max(needed, this.bytes.length * 2));
      grown.set(this.bytes.subarray(0, this.length));
      this.bytes = grown;
    }
    const searchFrom = Math.max(0, this.length - 3);
    this.bytes.set(chunk, this.length);
    this.length = needed;
    if (!this.headersComplete) this.findHeaderEnd(searchFrom);
  }

  private findHeaderEnd(from: number): void {
    for (let i = from; i + 3 < this.length; i++) {
      if (
        this.bytes[i] === HEADER_END[0] &&
        this.bytes[i + 1] === HEADER_END[1] &&
        this.bytes[i + 2] === HEADER_END[2] &&
        this.bytes[i + 3] === HEADER_END[3]
      ) {
        this.headerEnd = i;
        const headers = this.decode(0, i);
        const m = headers.match(/^Content-Length:\s*(\d+)\s*$/im);
        this.declaredLength = m ? parseInt(m[1], 10) : 0;
        return;
      }
    }
  }

  private decode(start: number, end: number): string {
    return decodeUtf8(this.bytes.subarray(start, end));
  }

  /** Everything received so far, decoded as UTF-8. */
  text(): string {
    return this.decode(0, this.length);
  }
}

/** UTF-8 bytes to a string. Falls back to a hand decoder where TextDecoder is missing. */
export function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    let cp = 0xfffd;
    if (b < 0x80) cp = b;
    else if (b >= 0xc2 && b < 0xe0 && i < bytes.length) {
      cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
    } else if (b >= 0xe0 && b < 0xf0 && i + 1 < bytes.length) {
      cp =
        ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    } else if (b >= 0xf0 && b < 0xf5 && i + 2 < bytes.length) {
      cp =
        ((b & 0x07) << 18) |
        ((bytes[i++] & 0x3f) << 12) |
        ((bytes[i++] & 0x3f) << 6) |
        (bytes[i++] & 0x3f);
    }
    out += String.fromCodePoint(cp);
  }
  return out;
}
