const FORBIDDEN = /[\p{Cc}\p{Cf}]/u;

/**
 * What is wrong with an escaped finding text, or undefined: no raw angle brackets, no image start, no link except an https
 * one, every ampersand an entity of ours, every backtick escaped, no control or format character, no lone surrogate.
 */
export function problem(out: string): string | undefined {
  if (out.includes("<") || out.includes(">")) return "raw angle bracket";
  if (out.includes("![")) return "image start";
  for (let i = out.indexOf("]("); i >= 0; i = out.indexOf("](", i + 1)) {
    if (
      !/^\]\(https:\/\/[A-Za-z0-9.-]{1,253}[^)\s<>"`\\]*\)/.test(out.slice(i))
    ) {
      return `link that is not https at ${String(i)}`;
    }
  }
  // What GFM turns into a link by itself: an address, "www." or a mail address, unless escaped. Kept links are cut out first.
  const bare = out.replace(/\]\(https:\/\/[^)\s]*\)/g, "](");
  if (
    /(?<!\\):\/\//.test(bare) ||
    /www\./i.test(bare) ||
    /(?<!\\)@/.test(bare)
  ) {
    return "bare address";
  }
  if (/&(?!amp;|lt;|gt;|#33;)/.test(out)) return "entity not allowed";
  if (/(?<!\\)(?:\\\\)*`/.test(out)) return "raw backtick";
  for (const ch of out) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0xd800 && cp <= 0xdfff) return "lone surrogate";
    if (ch !== "\n" && FORBIDDEN.test(ch))
      return `character U+${cp.toString(16)}`;
  }
  return undefined;
}
