import { isPublic, normalize } from "../model/host-names";
import type { ResultStore } from "../model/result-store";

import {
  LOGIN_WATCH_CAPS,
  mediaType,
  readableEncoding,
  type SeenResponse,
  tooBig,
} from "./login-watch";

// not ported: HttpResponseReceived, the CachedFlag setting read (the adapter reads the setting) and store.lastLabels() (hasDomain is used instead)

export interface HarvestCaps {
  /** New names taken from one response; the rest come with the next ones. */
  readonly perResponse: number;
  /** New names taken for one domain in a session, so a hostile page cannot flood the table. */
  readonly perDomain: number;
  /** Header text beyond this is not read. */
  readonly headBytes: number;
}

export const HARVEST_CAPS: HarvestCaps = {
  perResponse: 50,
  perDomain: 2000,
  headBytes: 64 * 1024,
};

const MAX_NAME = 253;
/** Response headers that carry host names, read when the adapter does not list the header names. */
const HOST_HEADERS = [
  "Location",
  "Content-Location",
  "Content-Security-Policy",
  "Content-Security-Policy-Report-Only",
  "Access-Control-Allow-Origin",
  "Link",
  "Refresh",
  "Set-Cookie",
  "Report-To",
  "Alt-Svc",
];
const TEXT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "text/ecmascript",
  "application/json",
  "text/css",
  "text/plain",
  "text/xml",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "text/yaml",
  "text/x-yaml",
  "text/event-stream",
]);

function isTextType(contentType: string | undefined): boolean {
  const type = mediaType(contentType);
  return (
    TEXT_TYPES.has(type) || type.endsWith("+json") || type.endsWith("+xml")
  );
}

function isTokenChar(c: number): boolean {
  return (
    (c >= 97 && c <= 122) ||
    (c >= 65 && c <= 90) ||
    (c >= 48 && c <= 57) ||
    c === 46 ||
    c === 45
  );
}

function isHex(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70);
}

const DOT = 46;
const PERCENT = 37;
const BACKSLASH = 92;
const STAR = 42;
const LOWER_U = 117;
const LOWER_X = 120;
const DIGIT_TWO = 50;
const DIGIT_FIVE = 53;
/** b f n r t v 0 */
const SIMPLE_ESCAPES = [98, 102, 110, 114, 116, 118, 48];

/**
 * Past the escape letters of a JS or JSON string after a backslash: u and four hex digits, x and two, or one of
 * b f n r t v 0. A doubled backslash (a UNC path, \\\\nas.example.com) is no escape and keeps its first letter.
 */
function afterEscape(
  bytes: Uint8Array,
  from: number,
  end: number,
  doubled: boolean,
): number {
  if (doubled) return from;
  const c = (i: number): number => bytes[i] ?? 0;
  if (
    end - from > 5 &&
    c(from) === LOWER_U &&
    isHex(c(from + 1)) &&
    isHex(c(from + 2)) &&
    isHex(c(from + 3)) &&
    isHex(c(from + 4))
  ) {
    return from + 5;
  }
  if (
    end - from > 3 &&
    c(from) === LOWER_X &&
    isHex(c(from + 1)) &&
    isHex(c(from + 2))
  ) {
    return from + 3;
  }
  if (end - from > 4 && SIMPLE_ESCAPES.includes(c(from))) return from + 1;
  return from;
}

/**
 * The bytes of a text, up to `limit`: ASCII as it is, anything else as 0x80, which is never part of a name. No TextEncoder:
 * Caido's runtime may not have one.
 */
function ascii(text: string, limit: number): Uint8Array {
  const n = Math.min(text.length, limit);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    out[i] = c < 128 ? c : 128;
  }
  return out;
}

/** The text of a token's bytes: they are ASCII letters, digits, dots and hyphens. */
function tokenText(bytes: Uint8Array, from: number, to: number): string {
  let out = "";
  for (let i = from; i < to; i++) out += String.fromCharCode(bytes[i] ?? 0);
  return out.toLowerCase();
}

/** Names of one response by the table domain that owns them, in the order met, up to the per-response cap. */
class Names {
  readonly byDomain = new Map<string, string[]>();
  private readonly met = new Set<string>();
  private count = 0;

  constructor(
    private readonly store: ResultStore,
    private readonly cap: number,
  ) {}

  full(): boolean {
    return this.count >= this.cap;
  }

  token(lower: string): void {
    if (this.full() || this.met.has(lower)) return;
    this.met.add(lower);
    const domain = this.owner(lower);
    if (domain === undefined) return;
    const name = normalize(lower);
    if (
      name === undefined ||
      !isPublic(name) ||
      this.store.peek(name) !== undefined
    )
      return;
    const list = this.byDomain.get(domain) ?? [];
    list.push(name);
    this.byDomain.set(domain, list);
    this.count++;
  }

  /** The most specific table domain the name is under, or undefined; the name itself being a table domain is not a find. */
  private owner(name: string): string | undefined {
    if (this.store.hasDomain(name)) return undefined;
    for (
      let dot = name.indexOf(".");
      dot >= 0;
      dot = name.indexOf(".", dot + 1)
    ) {
      const parent = name.slice(dot + 1);
      if (this.store.hasDomain(parent)) return parent;
    }
    return undefined;
  }
}

/**
 * Finds names under the domains of the results table in responses Caido already has: headers and the start of text
 * bodies. New names become Found rows marked "seen in responses". It sends nothing, never touches scope and never asks a
 * target for anything.
 */
export class HostHarvest {
  private readonly perDomain = new Map<string, number>();

  constructor(
    private readonly store: ResultStore,
    private readonly caps: HarvestCaps = HARVEST_CAPS,
    private readonly bodyBytes: number = LOGIN_WATCH_CAPS.bodyBytes,
  ) {}

  /** The new names added to the table, normalized. */
  seen(r: SeenResponse): string[] {
    if (!this.store.hasDomains() || tooBig(r)) return [];
    const names = new Names(this.store, this.caps.perResponse);
    this.scan(this.head(r), names);
    // HostHarvest keeps Java's body rule: any text type, on any host, whether it has a row or not. The brief's rule
    // "HTML only, host with a row, no login page yet" is LoginWatch's.
    if (
      !names.full() &&
      r.bodyLength > 0 &&
      isTextType(r.contentType) &&
      readableEncoding(r)
    ) {
      // The bytes are scanned in place: no string of the whole body is built.
      this.scan(r.bodyStart().subarray(0, this.bodyBytes), names);
    }
    return this.add(names);
  }

  /** The header lines as bytes, up to the cap. Non-ASCII bytes are never part of a name. */
  private head(r: SeenResponse): Uint8Array {
    const lines: string[] = [];
    for (const name of r.headerNames ?? HOST_HEADERS) {
      const value = r.headers(name);
      if (value !== undefined) lines.push(`${name}: ${value}`);
    }
    return ascii(lines.join("\r\n"), this.caps.headBytes);
  }

  private add(names: Names): string[] {
    const out: string[] = [];
    for (const [domain, hosts] of names.byDomain) {
      const used = this.perDomain.get(domain) ?? 0;
      const room = Math.min(hosts.length, this.caps.perDomain - used);
      if (room <= 0) continue;
      const added = this.store.foundSeen(domain, hosts.slice(0, room));
      this.perDomain.set(domain, used + added.length);
      out.push(...added);
    }
    return out;
  }

  /**
   * One pass: runs of letters, digits, dots and hyphens that hold a dot are the candidates. A run after "%" loses the
   * two hex digits of the escape, one after a backslash the u and four digits or the x and two of a JS escape, and a run
   * that starts with a dot after "*" is a wildcard and is dropped.
   */
  private scan(bytes: Uint8Array, names: Names): void {
    const n = bytes.length;
    let i = 0;
    while (i < n && !names.full()) {
      if (!isTokenChar(bytes[i] ?? 0)) {
        i++;
        continue;
      }
      const start = i;
      let dot = false;
      while (i < n && isTokenChar(bytes[i] ?? 0)) {
        dot ||= bytes[i] === DOT;
        i++;
      }
      if (dot) this.candidate(bytes, start, i, names);
    }
  }

  private candidate(
    bytes: Uint8Array,
    start: number,
    end: number,
    names: Names,
  ): void {
    let from = start;
    const c = (i: number): number => bytes[i] ?? 0;
    const before = start > 0 ? c(start - 1) : 0;
    if (before === PERCENT) {
      // Nested encoding: %252F is "%2F" encoded again, and so on.
      while (
        end - from > 4 &&
        c(from) === DIGIT_TWO &&
        c(from + 1) === DIGIT_FIVE
      ) {
        from += 2;
      }
      if (end - from > 2 && isHex(c(from)) && isHex(c(from + 1))) from += 2;
    } else if (before === BACKSLASH) {
      from = afterEscape(
        bytes,
        from,
        end,
        start >= 2 && c(start - 2) === BACKSLASH,
      );
    }
    if (from === start && c(from) === DOT && before === STAR) return;
    while (from < end && c(from) === DOT) from++;
    let to = end;
    while (to > from && c(to - 1) === DOT) to--;
    if (to - from < 4 || to - from > MAX_NAME) return;
    names.token(tokenText(bytes, from, to));
  }
}
