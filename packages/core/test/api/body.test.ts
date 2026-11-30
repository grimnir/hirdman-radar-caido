import { describe, expect, it } from "vitest";

import { MAX_BODY, readBody, TransportError } from "../../src/index";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function failure(fn: () => unknown): TransportError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(TransportError);
    return e as TransportError;
  }
  throw new Error("expected TransportError");
}

describe("readBody", () => {
  const name = '{"name":"Яндекс Почта"}';

  it("a body without content-encoding is read as utf8", () => {
    expect(readBody(enc(name), undefined)).toBe(name);
    expect(readBody(enc(name), "")).toBe(name);
    expect(readBody(enc(name), " Identity ")).toBe(name);
  });

  it("a gzip body the transport already inflated is read", () => {
    // Java inflated gzip itself; both Caido transports do it before core sees the bytes.
    expect(readBody(enc(name), "gzip")).toBe(name);
    expect(readBody(enc(name), " GZIP ")).toBe(name);
  });

  it("an empty body stays empty whatever the encoding", () => {
    expect(readBody(new Uint8Array(0), "gzip")).toBe("");
  });

  it("a body exactly at the cap is kept", () => {
    const plain = new Uint8Array(MAX_BODY).fill(0x61);
    expect(readBody(plain, "gzip").length).toBe(MAX_BODY);
  });

  it("a body over the cap is refused as too large", () => {
    const e = failure(() => readBody(new Uint8Array(MAX_BODY + 1), "gzip"));
    expect(e.failure).toBe("too-large");
    expect(e.message).toBe("answer larger than 8 MB");
  });

  it("a body that is not valid utf8 is unreadable", () => {
    expect(
      failure(() => readBody(Uint8Array.of(0x7b, 0xff, 0x7d), undefined))
        .failure,
    ).toBe("unreadable");
  });

  it("a body already inflated is plain even with the gzip header", () => {
    expect(readBody(enc("{}"), "gzip")).toBe("{}");
    expect(readBody(enc("{"), "gzip")).toBe("{");
  });

  it("a long encoding name is cut in the message", () => {
    const e = failure(() => readBody(enc("{}"), "x".repeat(500)));
    expect(e.failure).toBe("unreadable");
    expect(e.message).toBe(
      `answer compressed with ${"x".repeat(64)}, which was not asked for`,
    );
  });

  it("any other encoding is unreadable", () => {
    for (const encoding of ["br", "deflate", "zstd", "gzip, br", "compress"]) {
      const e = failure(() => readBody(enc("{}"), encoding));
      expect(e.failure).toBe("unreadable");
      expect(e.message).toBe(
        `answer compressed with ${encoding}, which was not asked for`,
      );
    }
  });

  it("a body is read where the runtime has no TextDecoder", () => {
    // Caido's runtime declares none; readBody must not need it.
    const saved = globalThis.TextDecoder;
    const bytes = enc(name);
    try {
      // @ts-expect-error -- removed on purpose for the test
      delete globalThis.TextDecoder;
      expect(readBody(bytes, undefined)).toBe(name);
      expect(
        failure(() => readBody(Uint8Array.of(0xed, 0xa0, 0x80), undefined))
          .failure,
      ).toBe("unreadable");
    } finally {
      globalThis.TextDecoder = saved;
    }
  });

  it("the bytes are not changed by the reader", () => {
    const bytes = Uint8Array.of(0x7b, 0x7d);
    readBody(bytes, undefined);
    expect(Array.from(bytes)).toEqual([0x7b, 0x7d]);
  });

  // not ported: aGzipBodyIsInflated, aBombOverTheCapIsRefusedAsTooLarge, aTruncatedGzipBodyIsUnreadable,
  //   aDamagedGzipBodyWithTheMagicBytesIsStillUnreadable: core never inflates, the Caido transport does.
  // not ported: the inflatePrefix tests (deflate/gzip prefix reading) belong to the HTML-reading task, if it needs them.
});
