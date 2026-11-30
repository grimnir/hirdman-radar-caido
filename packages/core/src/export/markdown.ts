import { oneLine } from "../api/text";

const SPECIAL = "\\`*_{}[]<>()#+!|~@";

const SCHEME = /([a-zA-Z][a-zA-Z0-9+.-]*):\/\//g;
const WWW = /\b(www)\./gi;

/**
 * Text from the server made safe to paste into a Markdown report (Burp's escaping, as it was): one line, no tags, links,
 * emphasis or table breaks, each Markdown mark shown as itself.
 */
export function escapeForReport(text: string | undefined): string {
  if (text === undefined) return "";
  const line = oneLine(text);
  let b = "";
  for (const c of line) {
    if (SPECIAL.includes(c)) b += "\\";
    b += c;
  }
  // A bare address would still become a link in some report tools: break the scheme and the www.
  return b.replace(SCHEME, "$1:\\/\\/").replace(WWW, "$1\\.");
}
