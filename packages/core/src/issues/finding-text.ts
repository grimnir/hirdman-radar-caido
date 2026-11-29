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
function escapeText(s: string, tail: string): string {
  let out = "";
  let start =
    tail === "" || tail.endsWith("\n") || tail === "\n- " || tail === "- ";
  let nl = tail.endsWith("\n\n") ? 2 : tail.endsWith("\n") ? 1 : 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === "\n") {
      if (nl < 2) out += "\n";
      nl++;
      start = true;
      continue;
    }
    if (start && (ch === " " || ch === "\t")) continue;
    nl = 0;
    if (start) {
      start = false;
      if ("#+-=".includes(ch)) {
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
  return escapeText(sanitize(text), "").trim();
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

  const flush = (): void => {
    if (buf === "") return;
    if (link === undefined) out += escapeText(buf, out.slice(-3));
    else link.text += escapeText(buf, "x");
    buf = "";
  };
  /** Line structure of our own; inside a link it is a space. */
  const structure = (text: string): void => {
    flush();
    if (link !== undefined) {
      link.text += " ";
      return;
    }
    if (out === "" && text.startsWith("\n")) return;
    const have = out.endsWith("\n\n") ? 2 : out.endsWith("\n") ? 1 : 0;
    out += text.startsWith("\n") ? text.slice(0, Math.max(0, 2 - have)) : text;
  };
  const endLink = (): void => {
    flush();
    const l = link;
    link = undefined;
    if (l === undefined) return;
    const label = l.text.replace(/\s+/g, " ").trim();
    // "![" would start an image.
    if (out.endsWith("!")) out = `${out.slice(0, -1)}&#33;`;
    const from = out.length;
    out += `[${label === "" ? escapeText(l.url, "x") : label}](${target(l.url)})`;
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
          flush();
          open.push("a");
          if (o.links === true) link = { url: m[0].slice(9, -2), text: "" };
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
  let t = c.text.slice(0, cut).replace(/\s+$/, "");
  t = t.replace(/&[#A-Za-z0-9]*$/, "");
  const slashes = /\\+$/.exec(t);
  if (slashes !== null && slashes[0].length % 2 === 1) t = t.slice(0, -1);
  if (/[\ud800-\udbff]$/.test(t)) t = t.slice(0, -1);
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

/** The pieces of a description; each is escaped text already. */
export interface DescriptionParts {
  readonly detail?: string;
  /** The plugin's own paragraphs after the detail. */
  readonly lines?: readonly string[];
  readonly remediation?: string;
  readonly background?: string;
}

/** The notes of the server's /meta, escaped, one paragraph each. */
function noteParagraphs(notes: Notes | undefined): string[] {
  if (notes === undefined) return [];
  return [notes.database, notes.coverage, notes.countsOnly, notes.announcement]
    .map(plainText)
    .filter((n) => n !== "");
}

/** A description from escaped pieces: the severity line, detail, plugin lines, remediation, background, then the notes. */
export function describe(
  severity: Risk,
  parts: DescriptionParts,
  notes?: Notes,
): string {
  const paragraphs = [
    header(severity),
    parts.detail ?? "",
    ...(parts.lines ?? []),
    parts.remediation === undefined || parts.remediation === ""
      ? ""
      : `Remediation:\n\n${parts.remediation}`,
    parts.background === undefined || parts.background === ""
      ? ""
      : `Background:\n\n${parts.background}`,
    ...noteParagraphs(notes),
  ];
  return paragraphs.filter((p) => p !== "").join("\n\n");
}

/**
 * A finding's description for Caido: the severity line, the server's detail HTML as escaped text (2000 characters at
 * most), then the server's notes. Nothing in it is markup the server wrote.
 */
export function findingDescription(
  severity: Risk,
  serverHtml: string,
  notes: Notes,
): string {
  return describe(severity, { detail: htmlText(serverHtml) }, notes);
}
