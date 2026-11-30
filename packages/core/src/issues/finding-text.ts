import type { Notes } from "../api/meta";
import { type Risk, riskLabel } from "../model/risk";

/** Longest piece of server text (detail, remediation, background, one note) kept in a description. */
export const MAX_DETAIL_CHARS = 2000;
/** Server HTML beyond this is ignored. */
const MAX_HTML = 10_000;
/** Deeper tags are text, as in the Burp extension. */
const MAX_DEPTH = 6;
const TAGS = ["p", "b", "i", "ul", "ol", "li"] as const;
// Only the exact form the server writes: https, no attributes but href, no quotes, spaces or & in the address.
const LINK =
  /<a href="https:\/\/([A-Za-z0-9.-]{1,253})(?:\/[A-Za-z0-9._~!$()*+,;=:@%/?#-]{0,300})?">/y;
/** Hosts the server's references point to, each also with "www.". */
const LINK_HOSTS = new Set([
  "hirdman.pro",
  "cwe.mitre.org",
  "capec.mitre.org",
  "attack.mitre.org",
  "owasp.org",
  "cheatsheetseries.owasp.org",
  "cisa.gov",
  "pages.nist.gov",
]);
// Named entities that only stand for text; numeric ones are decoded and go through the raw character rules.
const ENTITY =
  /&(?:(amp|lt|gt|quot|nbsp)|#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6}));/y;
const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: " ",
};
const CONFIDENCE = "Confidence: Tentative (counts not verified by an analyst).";

export interface HtmlTextOptions {
  /** Keep links from the allowed hosts as Markdown links; otherwise a link keeps its text and loses its address. */
  readonly links?: boolean;
  /** The radar server's host, which links may also point to. */
  readonly serverHost?: string | undefined;
}

type Span = readonly [number, number];

/** A character the text may keep: no control (but line breaks and tabs), format (bidi), surrogate or invalid code point. */
function keep(cp: number): boolean {
  if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return false;
  if (cp === 9 || cp === 10 || cp === 13) return true;
  return !/[\p{Cc}\p{Cf}]/u.test(String.fromCodePoint(cp));
}

function sanitize(s: string): string {
  let out = "";
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i) ?? 0;
    i += cp > 0xffff ? 2 : 1;
    if (keep(cp)) out += String.fromCodePoint(cp);
  }
  return out.replace(/\r\n?/g, "\n");
}

function escapeChar(ch: string, s: string, i: number, prev: string): string {
  switch (ch) {
    case "&":
      return "&amp;";
    case "<":
      return "&lt;";
    case ">":
      return "&gt;";
    case "\\":
    case "`":
    case "*":
    case "_":
    case "~":
    case "|":
    case "[":
    case "]":
    case "@":
      return `\\${ch}`;
    // A "(" right after a bracket is where a link address would start.
    case "(":
      return prev === "]" ? "\\(" : "(";
    // "://" and "www." would become links by themselves.
    case ":":
      return s.startsWith("//", i + 1) ? "\\:" : ":";
    case ".":
      return /www$/i.test(s.slice(Math.max(0, i - 3), i)) ? "\\." : ".";
    default:
      return ch;
  }
}

/**
 * Text as Markdown text. `tail` is the end of what comes before it: it tells whether the text starts a line, how many
 * line breaks are already there, and which character the first one follows. Runs of line breaks shrink to one blank line.
 */
function escapeText(text: string, tail: string, atStart: boolean): string {
  // Every line ending counts, however it was written (CR, CRLF, the Unicode separators).
  const s = text.replace(/\r\n?|[\u2028\u2029]/g, "\n");
  let out = "";
  let start = atStart;
  let nl = tail.endsWith("\n\n") ? 2 : tail.endsWith("\n") ? 1 : 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === "\n") {
      if (nl < 2) out += "\n";
      nl++;
      start = true;
      continue;
    }
    if (start && /\s/.test(ch)) continue;
    nl = 0;
    if (start) {
      start = false;
      if ("#+-=:".includes(ch)) {
        out += `\\${ch}`;
        continue;
      }
      const m = /^[0-9]{1,9}[.)]/.exec(s.slice(i, i + 10));
      if (m !== null) {
        out += `${m[0].slice(0, -1)}\\${m[0].slice(-1)}`;
        i += m[0].length - 1;
        continue;
      }
    }
    const prev = i > 0 ? s.charAt(i - 1) : tail.slice(-1);
    out += escapeChar(ch, s, i, prev);
  }
  return out;
}

/**
 * Any text as Markdown text that shows as written: HTML and Markdown characters are escaped, a line cannot start a
 * heading, list or quote, and no address becomes a link by itself. Control, format and lone surrogate characters are dropped.
 */
export function escapeMarkdown(text: string): string {
  return escapeText(sanitize(text), "", true).trim();
}

function allowed(host: string, serverHost: string | undefined): boolean {
  const h = host.toLowerCase();
  return (
    h === serverHost?.toLowerCase() ||
    LINK_HOSTS.has(h.startsWith("www.") ? h.slice(4) : h)
  );
}

/** An address as the link target: parentheses cannot close the link early. */
function target(url: string): string {
  return url.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

interface Converted {
  readonly text: string;
  /** Where the Markdown links are, so a cut never lands inside one. */
  readonly spans: readonly Span[];
}

/** The server's HTML as escaped Markdown text: paragraphs, "- " items and, if asked, links; every other tag is text. */
function convert(html: string, o: HtmlTextOptions): Converted {
  const s = sanitize(html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html);
  const spans: Span[] = [];
  const open: string[] = [];
  let out = "";
  let buf = "";
  let link: { url: string; text: string } | undefined;
  // A list item's "- " is written with the item's first text: an empty one under a text line would underline it.
  let bullet = false;
  const startBullet = (): void => {
    if (!bullet) return;
    bullet = false;
    if (out !== "" && !out.endsWith("\n")) out += "\n";
    out += "- ";
  };

  const flush = (): void => {
    if (buf === "") return;
    if (link === undefined) {
      // A line start is the start of the line or only list prefixes before it, however the prefixes got there.
      const line = out.slice(out.lastIndexOf("\n") + 1);
      let e = escapeText(buf, out.slice(-3), bullet || /^(?:- )*$/.test(line));
      if (bullet) e = e.replace(/^\n+/, "");
      if (e !== "") startBullet();
      out += e;
    } else link.text += escapeText(buf, "x", false);
    buf = "";
  };
  /** Line structure of our own; inside a link it is a space. */
  const structure = (text: string): void => {
    flush();
    if (link !== undefined) {
      link.text += " ";
      return;
    }
    bullet = text === "- ";
    if (bullet || out === "") return;
    const have = out.endsWith("\n\n") ? 2 : out.endsWith("\n") ? 1 : 0;
    out += text.startsWith("\n") ? text.slice(0, Math.max(0, 2 - have)) : text;
  };
  const endLink = (): void => {
    // A link that is not kept is plain text: its text must stay in the same chunk as the text around it.
    if (link === undefined) return;
    flush();
    const l = link;
    link = undefined;
    if (l === undefined) return;
    const label = l.text.replace(/\s+/g, " ").trim();
    startBullet();
    // "![" would start an image.
    if (out.endsWith("!")) out = `${out.slice(0, -1)}&#33;`;
    const from = out.length;
    out += `[${label === "" ? escapeText(l.url, "x", false) : label}](${target(l.url)})`;
    spans.push([from, out.length]);
  };
  const opened = (tag: string): void => {
    if (tag === "li") structure("- ");
  };
  const closed = (tag: string): void => {
    if (tag === "p") structure("\n\n");
    else if (tag === "li") structure("\n");
    else if (tag === "a") endLink();
  };
  const closeTo = (index: number): void => {
    while (open.length > index) closed(open.pop() ?? "");
  };

  /** The tag at i: its end, or i when the "<" is text. */
  const tag = (i: number): number => {
    if (s.startsWith("<br>", i)) {
      structure("\n");
      return i + 4;
    }
    if (open.length < MAX_DEPTH) {
      for (const t of TAGS) {
        const opener = `<${t}>`;
        if (s.startsWith(opener, i)) {
          opened(t);
          open.push(t);
          return i + opener.length;
        }
      }
      if (!open.includes("a")) {
        LINK.lastIndex = i;
        const m = LINK.exec(s);
        const host = m?.[1];
        if (m !== null && host !== undefined && allowed(host, o.serverHost)) {
          open.push("a");
          if (o.links === true) {
            flush();
            link = { url: m[0].slice(9, -2), text: "" };
          }
          return i + m[0].length;
        }
      }
    }
    // Only an open tag can be closed.
    for (let k = open.length - 1; k >= 0; k--) {
      const closer = `</${open[k] ?? ""}>`;
      if (s.startsWith(closer, i)) {
        closeTo(k);
        return i + closer.length;
      }
    }
    return i;
  };

  let i = 0;
  while (i < s.length) {
    const ch = s.charAt(i);
    if (ch === "<") {
      const end = tag(i);
      if (end > i) {
        i = end;
        continue;
      }
    }
    if (ch === "&") {
      ENTITY.lastIndex = i;
      const m = ENTITY.exec(s);
      if (m !== null) {
        const named = m[1];
        if (named !== undefined) buf += NAMED[named] ?? "";
        else {
          const cp =
            m[2] !== undefined ? Number(m[2]) : parseInt(m[3] ?? "", 16);
          if (keep(cp)) buf += String.fromCodePoint(cp);
        }
        i += m[0].length;
        continue;
      }
    }
    const cp = s.codePointAt(i) ?? 0;
    buf += String.fromCodePoint(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  closeTo(0);
  flush();
  return { text: out.replace(/\s+$/, ""), spans };
}

/** The text cut to `max` characters with "..." at the end; the cut never splits an escape, entity or link. */
function cap(c: Converted, max: number): string {
  if (c.text.length <= max) return c.text;
  let cut = max - 3;
  for (const [from, to] of c.spans) {
    if (from < cut && cut < to) cut = from;
  }
  const after = Math.max(
    0,
    ...c.spans.map(([, to]) => to).filter((to) => to <= cut),
  );
  let t = c.text.slice(0, cut);
  // Each trim can uncover another fragment, so repeat until nothing changes.
  for (let before = ""; before !== t;) {
    before = t;
    t = t.replace(/\s+$/, "").replace(/&[#A-Za-z0-9]*$/, "");
    const slashes = /\\+$/.exec(t);
    if (slashes !== null && slashes[0].length % 2 === 1) t = t.slice(0, -1);
    if (/[\ud800-\udbff]$/.test(t)) t = t.slice(0, -1);
    // A stem such as "www" or "https:" would be an address once the dots follow; the cut leaves it out.
    const stem = /\S*(?:www|:|@)\S*$/i.exec(t.slice(after));
    if (stem !== null) t = t.slice(0, after + stem.index);
  }
  return `${t.replace(/\s+$/, "")}...`;
}

/**
 * Server HTML as escaped Markdown text of at most 2000 characters. Paragraphs, line breaks and lists stay; links keep
 * their text, or with `links` become Markdown links when they are https links to the reference sites or the radar
 * server; every other tag shows as text. The result never holds raw markup.
 */
export function htmlText(
  html: string | undefined,
  options: HtmlTextOptions = {},
): string {
  return html === undefined
    ? ""
    : cap(convert(html, options), MAX_DETAIL_CHARS);
}

/** Server text of one line or more, escaped and cut like `htmlText`. */
export function plainText(text: string | undefined): string {
  return text === undefined
    ? ""
    : cap({ text: escapeMarkdown(text), spans: [] }, MAX_DETAIL_CHARS);
}

/** The severity as the description names it. */
export function severityWord(severity: Risk): string {
  return severity === "NONE" ? "Information" : riskLabel(severity);
}

/** The first lines of every description: Caido findings have no severity or confidence field. */
function header(severity: Risk): string {
  return `Severity: ${severityWord(severity)}. ${CONFIDENCE}`;
}

/** What a description holds besides the detail; the HTML is the server's, the rest is escaped text already. */
export interface DescriptionExtra {
  /** Paragraphs of the plugin's own before the detail. */
  readonly intro?: string;
  /** The plugin's own paragraphs after the detail. */
  readonly lines?: readonly string[];
  readonly remediationHtml?: string | undefined;
  /** The only part whose allowed links stay links. */
  readonly backgroundHtml?: string | undefined;
  /** The radar server's host, which links may also point to. */
  readonly serverHost?: string | undefined;
}

/** The notes of the server's /meta, escaped, one paragraph each. */
function noteParagraphs(notes: Notes | undefined): string[] {
  if (notes === undefined) return [];
  return [notes.database, notes.coverage, notes.countsOnly, notes.announcement]
    .map(plainText)
    .filter((n) => n !== "");
}

function section(label: string, text: string): string {
  return text === "" ? "" : `${label}:\n\n${text}`;
}

/**
 * A finding's description for Caido, the one place descriptions are built: the severity line, the plugin's own intro,
 * the server's detail HTML as escaped text (2000 characters at most), the plugin's lines, remediation, background
 * (links to the reference sites stay Markdown links only here), then the server's notes. Nothing in it is markup the
 * server wrote.
 */
export function findingDescription(
  severity: Risk,
  serverHtml: string | undefined,
  notes: Notes | undefined,
  extra: DescriptionExtra = {},
): string {
  const serverHost = extra.serverHost;
  return [
    header(severity),
    extra.intro ?? "",
    htmlText(serverHtml, { serverHost }),
    ...(extra.lines ?? []),
    section("Remediation", htmlText(extra.remediationHtml, { serverHost })),
    section(
      "Background",
      htmlText(extra.backgroundHtml, { links: true, serverHost }),
    ),
    ...noteParagraphs(notes),
  ]
    .filter((p) => p !== "")
    .join("\n\n");
}

const ESCAPES: Readonly<Record<string, string>> = {
  "<": "&lt;",
  ">": "&gt;",
  "&": "&amp;",
  '"': "&quot;",
  "'": "&#39;",
};

/** One character as text: markup escaped; control, format, surrogate and invalid code points dropped. */
function cleanChar(cp: number): string {
  const ch = String.fromCodePoint(cp);
  const escaped = ESCAPES[ch];
  if (escaped !== undefined) return escaped;
  return keep(cp) ? ch : "";
}

/** The text with the allowed tags kept and everything else escaped, as Java's `IssueHtml.clean` writes it. */
function cleanHtml(html: string): string {
  const s = html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html;
  let out = "";
  // Open tags, innermost last: a closer shuts everything inside it, the rest is shut at the end.
  const open: string[] = [];
  const tag = (i: number): number => {
    if (s.startsWith("<br>", i)) {
      out += "<br>";
      return i + 4;
    }
    if (open.length < MAX_DEPTH) {
      for (const t of TAGS) {
        const opener = `<${t}>`;
        if (s.startsWith(opener, i)) {
          out += opener;
          open.push(t);
          return i + opener.length;
        }
      }
      if (!open.includes("a")) {
        LINK.lastIndex = i;
        const m = LINK.exec(s);
        const host = m?.[1];
        if (m !== null && host !== undefined && allowed(host, undefined)) {
          out += m[0];
          open.push("a");
          return i + m[0].length;
        }
      }
    }
    for (let k = open.length - 1; k >= 0; k--) {
      const t = open[k] ?? "";
      if (s.startsWith(`</${t}>`, i)) {
        while (open.length > k) out += `</${open.pop() ?? ""}>`;
        return i + t.length + 3;
      }
    }
    return i;
  };
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i) ?? 0;
    if (cp === 0x3c) {
      const end = tag(i);
      if (end > i) {
        i = end;
        continue;
      }
    }
    if (cp === 0x26) {
      ENTITY.lastIndex = i;
      const m = ENTITY.exec(s);
      if (m !== null) {
        const [whole, named, dec, hex] = m;
        if (named !== undefined) out += whole;
        else
          out += cleanChar(
            validCode(
              Number.parseInt(dec ?? hex ?? "0", dec === undefined ? 16 : 10),
            ),
          );
        i += whole.length;
        continue;
      }
    }
    out += cleanChar(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  while (open.length > 0) out += `</${open.pop() ?? ""}>`;
  return out;
}

function validCode(cp: number): number {
  return cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? 0 : cp;
}

/**
 * The server's HTML as plain text for a text area, as the Burp extension showed it: allowed tags become line breaks and
 * bullets, other tags go, and the entities become characters. Indentation and empty list items stay, and the text is not
 * cut. What was escaped stays as the text it was, so the result is only ever shown as text, never as Markdown or HTML.
 */
export function plainHtml(html: string | undefined): string {
  if (html === undefined) return "";
  const s = cleanHtml(html)
    .replace(/<br>/g, "\n")
    .replace(/<\/p>/g, "\n\n")
    .replace(/<p>/g, "")
    .replace(/<\/li>/g, "\n")
    .replace(/<li>/g, "- ")
    .replace(/<[^>]*>/g, "")
    .replace(/&#([0-9]{1,7});/g, (_m, n: string) => {
      const c = Number(n);
      return c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)
        ? ""
        : String.fromCodePoint(c);
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
  return s.replace(/\n{3,}/g, "\n\n").trim();
}
