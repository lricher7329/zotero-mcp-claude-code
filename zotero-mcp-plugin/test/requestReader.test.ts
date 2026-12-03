/**
 * Tests for RequestAssembler: putting an HTTP request together from socket
 * reads of any size, and decoding it once.
 */

import { expect } from "chai";
import { RequestAssembler, decodeUtf8 } from "../src/modules/requestReader";

const enc = new TextEncoder();

function request(body: string, extraHeaders = ""): Uint8Array {
  const bodyBytes = enc.encode(body);
  const head = enc.encode(
    `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:23120\r\n${extraHeaders}Content-Length: ${bodyBytes.length}\r\n\r\n`,
  );
  const all = new Uint8Array(head.length + bodyBytes.length);
  all.set(head);
  all.set(bodyBytes, head.length);
  return all;
}

/** Feed the request the way the server does: never more than `wanted`, at most `available` a time. */
function feed(bytes: Uint8Array, available: number): RequestAssembler {
  const assembler = new RequestAssembler(1024 * 1024);
  let offset = 0;
  let guard = 0;
  while (assembler.wanted > 0 && offset < bytes.length) {
    if (guard++ > 100000) throw new Error("reader did not finish");
    const n = Math.min(available, assembler.wanted, bytes.length - offset);
    assembler.push(Array.from(bytes.subarray(offset, offset + n)));
    offset += n;
  }
  return assembler;
}

function bodyOf(assembler: RequestAssembler): string {
  const text = assembler.text();
  return text.substring(text.indexOf("\r\n\r\n") + 4);
}

describe("RequestAssembler", function () {
  it("reads a whole request that arrives in one piece", function () {
    const body = JSON.stringify({ pad: "x".repeat(200) });
    const a = feed(request(body), 100000);
    expect(a.complete).to.equal(true);
    expect(bodyOf(a)).to.equal(body);
  });

  it("reads bodies of every size across the 4 to 8 KB window", function () {
    // The old reader stalled for requests of about 4,097 to 8,192 bytes
    for (const size of [
      3000, 4000, 4096, 4097, 4500, 6000, 8191, 8192, 8193, 20000,
    ]) {
      const body = JSON.stringify({ pad: "x".repeat(size) });
      for (const available of [1, 7, 4096, 8192, 100000]) {
        const a = feed(request(body), available);
        expect(a.complete, `size ${size}, ${available} at a time`).to.equal(
          true,
        );
        expect(bodyOf(a)).to.equal(body);
      }
    }
  });

  it("keeps multi-byte characters whole however the reads fall", function () {
    const body = JSON.stringify({
      note: "95% CI 1.14–1.91 · β = 0.3 · 脑瘫 · 😀".repeat(150),
    });
    for (const available of [1, 2, 3, 5, 4096]) {
      const a = feed(request(body), available);
      expect(a.complete).to.equal(true);
      expect(bodyOf(a)).to.equal(body);
      expect(JSON.parse(bodyOf(a)).note.length).to.be.greaterThan(1000);
    }
  });

  it("counts Content-Length in bytes, not characters", function () {
    const body = "–".repeat(1000); // 3 bytes each
    const a = feed(request(body), 512);
    expect(a.contentLength).to.equal(3000);
    expect(a.complete).to.equal(true);
    expect(bodyOf(a)).to.equal(body);
  });

  it("finds the end of the headers when it is split across reads", function () {
    const bytes = request("{}");
    const headerEnd = new TextDecoder().decode(bytes).indexOf("\r\n\r\n");
    for (let split = headerEnd; split <= headerEnd + 4; split++) {
      const a = new RequestAssembler(1024);
      a.push(bytes.subarray(0, split));
      a.push(bytes.subarray(split));
      expect(a.complete, `split at ${split}`).to.equal(true);
    }
  });

  it("is complete at the headers when there is no body", function () {
    const a = new RequestAssembler(1024);
    a.push(enc.encode("GET /mcp/status HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"));
    expect(a.complete).to.equal(true);
    expect(a.wanted).to.equal(0);
    expect(a.contentLength).to.equal(0);
  });

  it("asks for more while the body is short, and nothing once it is whole", function () {
    const bytes = request("x".repeat(100));
    const a = new RequestAssembler(1024 * 1024);
    a.push(bytes.subarray(0, bytes.length - 40));
    expect(a.complete).to.equal(false);
    expect(a.wanted).to.equal(40);
    a.push(bytes.subarray(bytes.length - 40));
    expect(a.wanted).to.equal(0);
  });

  it("flags a declared body over the limit and stops reading", function () {
    const a = new RequestAssembler(1000);
    a.push(enc.encode("POST /mcp HTTP/1.1\r\nContent-Length: 5000\r\n\r\n"));
    expect(a.tooLarge).to.equal(true);
    expect(a.wanted).to.equal(0);
  });

  it("stops asking once headers alone pass the limit", function () {
    const a = new RequestAssembler(100);
    a.push(enc.encode("POST /mcp HTTP/1.1\r\nX-Pad: " + "a".repeat(200)));
    expect(a.headersComplete).to.equal(false);
    expect(a.wanted).to.equal(0);
  });

  it("does not take a Content-Length look-alike from another header", function () {
    const a = new RequestAssembler(1024);
    a.push(
      enc.encode(
        "POST /mcp HTTP/1.1\r\nX-Content-Length: 99\r\nContent-Length: 2\r\n\r\n{}",
      ),
    );
    expect(a.contentLength).to.equal(2);
    expect(a.complete).to.equal(true);
  });

  describe("decodeUtf8", function () {
    it("matches TextDecoder with the fallback decoder", function () {
      const text = "plain – dash · 脑瘫 · 😀 · é";
      const bytes = enc.encode(text);
      const saved = (globalThis as any).TextDecoder;
      try {
        (globalThis as any).TextDecoder = undefined;
        expect(decodeUtf8(bytes)).to.equal(text);
      } finally {
        (globalThis as any).TextDecoder = saved;
      }
      expect(decodeUtf8(bytes)).to.equal(text);
    });
  });
});
