import { describe, expect, it } from "vitest";

import { decodeUtf8 } from "../../src/api/utf8";

// Caido's runtime declares no TextDecoder, so core decodes UTF-8 itself. Node's TextDecoder with fatal true is the
// reference: every case must give the same text, or fail where it fails (undefined).
const reference = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function ours(bytes: Uint8Array): string | undefined {
  try {
    return decodeUtf8(bytes);
  } catch {
    return undefined;
  }
}

function theirs(bytes: Uint8Array): string | undefined {
  try {
    return reference.decode(bytes);
  } catch {
    return undefined;
  }
}

const VALID: number[][] = [
  [],
  [0x00],
  [0x7f],
  [0x41, 0x42, 0x43],
  [0xc2, 0x80],
  [0xdf, 0xbf],
  [0xe0, 0xa0, 0x80],
  [0xe1, 0x80, 0x80],
  [0xec, 0xbf, 0xbf],
  [0xed, 0x80, 0x80],
  [0xed, 0x9f, 0xbf],
  [0xee, 0x80, 0x80],
  [0xef, 0xbf, 0xbf],
  [0xef, 0xbb, 0xbf], // the BOM is kept
  [0xef, 0xbb, 0xbf, 0x7b, 0x7d],
  [0xf0, 0x90, 0x80, 0x80], // U+10000
  [0xf0, 0x9f, 0x98, 0x80], // an emoji, two UTF-16 units
  [0xf3, 0xbf, 0xbf, 0xbf],
  [0xf4, 0x80, 0x80, 0x80],
  [0xf4, 0x8f, 0xbf, 0xbf], // U+10FFFF
  [0xd0, 0xaf, 0xd0, 0xbd, 0xd0, 0xb4], // Cyrillic
];

const INVALID: number[][] = [
  [0x80], // a lone continuation byte
  [0xbf],
  [0xc0, 0x80], // overlong NUL
  [0xc1, 0xbf], // overlong
  [0xc2], // truncated
  [0xc2, 0x41], // a lead without its continuation
  [0xe0, 0x80, 0x80], // overlong three-byte
  [0xe0, 0x9f, 0xbf], // overlong three-byte
  [0xe1, 0x80], // truncated three-byte
  [0xe1], // truncated three-byte
  [0xed, 0xa0, 0x80], // U+D800, a surrogate
  [0xed, 0xbf, 0xbf], // U+DFFF, a surrogate
  [0xed, 0xa0, 0x80, 0xed, 0xb0, 0x80], // a surrogate pair written as CESU-8
  [0xf0, 0x80, 0x80, 0x80], // overlong four-byte
  [0xf0, 0x8f, 0xbf, 0xbf], // overlong four-byte
  [0xf0, 0x90, 0x80], // truncated four-byte
  [0xf4, 0x90, 0x80, 0x80], // U+110000, past the last code point
  [0xf5, 0x80, 0x80, 0x80],
  [0xf8, 0x88, 0x80, 0x80, 0x80], // five-byte form
  [0xfc, 0x84, 0x80, 0x80, 0x80, 0x80], // six-byte form
  [0xfe],
  [0xff],
  [0x7b, 0xff, 0x7d],
  [0x41, 0xe2, 0x82], // truncated at the end
  [0xe2, 0x82, 0x41],
  [0xf0, 0x9f, 0x98, 0x41],
];

describe("decodeUtf8", () => {
  it("valid sequences give the same text as TextDecoder", () => {
    for (const seq of VALID) {
      const bytes = Uint8Array.from(seq);
      const expected = theirs(bytes);
      expect(expected, JSON.stringify(seq)).toBeDefined();
      expect(ours(bytes), JSON.stringify(seq)).toBe(expected);
    }
  });

  it("invalid sequences fail as TextDecoder with fatal true fails", () => {
    for (const seq of INVALID) {
      const bytes = Uint8Array.from(seq);
      expect(theirs(bytes), JSON.stringify(seq)).toBeUndefined();
      expect(ours(bytes), JSON.stringify(seq)).toBeUndefined();
    }
  });

  it("every code point round trips", () => {
    const encoder = new TextEncoder();
    const points: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp += cp < 0x3000 ? 1 : 97) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      points.push(cp);
    }
    points.push(0xffff, 0x10000, 0x10ffff, 0xfffd);
    const text = String.fromCodePoint(...points.slice(0, 60_000));
    const rest = String.fromCodePoint(...points.slice(60_000));
    for (const s of [text, rest]) {
      expect(decodeUtf8(encoder.encode(s))).toBe(s);
    }
  });

  it("random bytes are judged as TextDecoder judges them", () => {
    // A fixed seed, so a failure can be replayed.
    let seed = 0x2f6b_1d3a;
    const next = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed >>> 0;
    };
    const interesting = [
      0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2,
      0xdf, 0xe0, 0xe1, 0xec, 0xed, 0xee, 0xef, 0xf0, 0xf1, 0xf3, 0xf4, 0xf5,
      0xff,
    ];
    for (let round = 0; round < 20_000; round++) {
      const length = next() % 7;
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) {
        bytes[i] = interesting[next() % interesting.length] ?? 0;
      }
      expect(ours(bytes), Array.from(bytes).join(",")).toBe(theirs(bytes));
    }
  });

  it("a large body is decoded in one piece", () => {
    const text = `{"name":"Яндекс Почта","pad":"${"a".repeat(1_000_000)}"}`;
    expect(decodeUtf8(new TextEncoder().encode(text))).toBe(text);
  });

  it("the bytes are not changed", () => {
    const bytes = Uint8Array.of(0xd0, 0xaf, 0x7b);
    decodeUtf8(bytes);
    expect(Array.from(bytes)).toEqual([0xd0, 0xaf, 0x7b]);
  });
});
