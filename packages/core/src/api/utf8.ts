/** How many UTF-16 units are turned into a string at once; String.fromCharCode takes them as arguments. */
const CHUNK = 8192;

function invalid(at: number): TypeError {
  return new TypeError(`not valid UTF-8 at byte ${at}`);
}

/**
 * Decodes UTF-8 strictly, as TextDecoder("utf-8", { fatal: true, ignoreBOM: true }) does: overlong forms,
 * surrogates, code points past U+10FFFF and cut sequences throw a TypeError; a BOM is kept as U+FEFF. Caido's
 * runtime declares no TextDecoder, so core does not rely on one.
 */
export function decodeUtf8(bytes: Uint8Array): string {
  const parts: string[] = [];
  const units = new Uint16Array(CHUNK + 1);
  let n = 0;
  const flush = (): void => {
    parts.push(
      String.fromCharCode.apply(null, Array.from(units.subarray(0, n))),
    );
    n = 0;
  };
  const cont = (at: number, low = 0x80, high = 0xbf): number => {
    const b = bytes[at];
    if (b === undefined || b < low || b > high) throw invalid(at);
    return b & 0x3f;
  };
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i] ?? 0;
    let cp: number;
    if (b < 0x80) {
      cp = b;
      i += 1;
    } else if (b >= 0xc2 && b <= 0xdf) {
      cp = ((b & 0x1f) << 6) | cont(i + 1);
      i += 2;
    } else if (b >= 0xe0 && b <= 0xef) {
      // E0 needs A0.. (no overlong), ED needs ..9F (no surrogate).
      const low = b === 0xe0 ? 0xa0 : 0x80;
      const high = b === 0xed ? 0x9f : 0xbf;
      cp = ((b & 0x0f) << 12) | (cont(i + 1, low, high) << 6) | cont(i + 2);
      i += 3;
    } else if (b >= 0xf0 && b <= 0xf4) {
      // F0 needs 90.. (no overlong), F4 needs ..8F (nothing past U+10FFFF).
      const low = b === 0xf0 ? 0x90 : 0x80;
      const high = b === 0xf4 ? 0x8f : 0xbf;
      cp =
        ((b & 0x07) << 18) |
        (cont(i + 1, low, high) << 12) |
        (cont(i + 2) << 6) |
        cont(i + 3);
      i += 4;
    } else {
      throw invalid(i);
    }
    if (cp < 0x10000) {
      units[n++] = cp;
    } else {
      const v = cp - 0x10000;
      units[n++] = 0xd800 | (v >> 10);
      units[n++] = 0xdc00 | (v & 0x3ff);
    }
    if (n >= CHUNK) flush();
  }
  if (n > 0) flush();
  return parts.join("");
}
