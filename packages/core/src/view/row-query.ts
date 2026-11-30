import { topPriority } from "../model/attack-order";
import type { HostResult } from "../model/host-result";

/** Longest search text taken; a longer one is an error, not a slow match. */
const MAX_LENGTH = 200;
const MAX_DIGITS = 9;

type Term = (r: HostResult, inScope: boolean) => boolean;

/**
 * The search field above the results table. Words are separated by spaces and all must match (AND):
 * plain text, or `host:text`: a part of the host name; `stealer>0`, `work>=10`: the Infostealer or Work count, with
 * `> >= < <= =`; a host that was not checked has no count and matches none; `breach>=2025`: the year of the latest
 * breach; a host without a dated breach matches none; `scope:in`, `scope:out`, `login:any`, `status:failed`,
 * `type:remote`. Case does not matter. A query that does not parse keeps `error` and matches every row.
 */
export interface RowQuery {
  readonly isEmpty: boolean;
  /** Why the text did not parse, or undefined. */
  readonly error: string | undefined;
  readonly matches: (r: HostResult, inScope: boolean) => boolean;
}

function query(terms: readonly Term[], error: string | undefined): RowQuery {
  return {
    isEmpty: terms.length === 0,
    error,
    matches: (r, inScope) => terms.every((t) => t(r, inScope)),
  };
}

/** No terms: every row. */
export const QUERY_NONE: RowQuery = query([], undefined);

function failed(message: string): RowQuery {
  return query([], message);
}

type Op = ">=" | "<=" | ">" | "<" | "=";

/** The two-character operators come before their one-character prefixes. */
const OPS: readonly Op[] = [">=", "<=", ">", "<", "="];

function test(op: Op, a: number, b: number): boolean {
  switch (op) {
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case "=":
      return a === b;
  }
}

/** The control characters Java's Character.isWhitespace counts: tab to carriage return, and the four separators. */
function isControlSpace(code: number): boolean {
  return (code >= 0x09 && code <= 0x0d) || (code >= 0x1c && code <= 0x1f);
}

const SEPARATOR = /^\p{Z}$/u;
/** Java's Character.isWhitespace: separators except the non-breaking ones, and the control characters above. */
const NON_BREAKING = new Set([0xa0, 0x2007, 0x202f]);

function isWhitespace(c: string): boolean {
  return (
    isControlSpace(c.charCodeAt(0)) ||
    (SEPARATOR.test(c) && !NON_BREAKING.has(c.charCodeAt(0)))
  );
}

/** Java's Character.isWhitespace or isSpaceChar. */
function isSpace(c: string): boolean {
  return isControlSpace(c.charCodeAt(0)) || SEPARATOR.test(c);
}

/** Java's String.isBlank. */
function isBlank(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (!isWhitespace(s.charAt(i))) return false;
  }
  return true;
}

function isDigits(s: string, n: number): boolean {
  for (let i = 0; i < n; i++) {
    const c = s.charAt(i);
    if (c < "0" || c > "9") return false;
  }
  return true;
}

function isNumber(s: string): boolean {
  return s.length > 0 && s.length <= MAX_DIGITS && isDigits(s, s.length);
}

/** The year of the newest dated breach source, or -1. */
function latestYear(r: HostResult): number {
  let best = -1;
  for (const s of r.sources) {
    const d = s.date;
    if (d !== undefined && d.length >= 4 && isDigits(d, 4)) {
      best = Math.max(best, Number(d.slice(0, 4)));
    }
  }
  return best;
}

function hostTerm(part: string): Term {
  return (r) => r.host.includes(part);
}

function comparator(token: string): number {
  for (let i = 0; i < token.length; i++) {
    const c = token.charAt(i);
    if (c === "<" || c === ">" || c === "=") return i;
  }
  return -1;
}

/** Reads the words; `message` says what was wrong when `term` returns undefined. */
class Parser {
  message = "";

  term(token: string): Term | undefined {
    const colon = token.indexOf(":");
    const cmp = comparator(token);
    if (colon >= 0 && (cmp < 0 || colon < cmp)) {
      return this.keyed(token, token.slice(0, colon), token.slice(colon + 1));
    }
    return cmp >= 0 ? this.compared(token, cmp) : hostTerm(token);
  }

  private keyed(token: string, key: string, value: string): Term | undefined {
    let t: Term | undefined;
    switch (key) {
      case "host":
        t = value === "" ? undefined : hostTerm(value);
        break;
      case "scope":
        t =
          value === "in"
            ? (_r, inScope) => inScope
            : value === "out"
              ? (_r, inScope) => !inScope
              : undefined;
        break;
      case "login":
        t = value === "any" ? (r) => r.login !== undefined : undefined;
        break;
      case "status":
        t = value === "failed" ? (r) => r.status === "NOT_CHECKED" : undefined;
        break;
      case "type":
        t = value === "remote" ? (r) => topPriority(r) : undefined;
        break;
    }
    if (t === undefined) this.message = `Unknown search term "${token}".`;
    return t;
  }

  private compared(token: string, at: number): Term | undefined {
    const field = token.slice(0, at);
    if (field !== "stealer" && field !== "work" && field !== "breach") {
      this.message = `Unknown search term "${token}".`;
      return undefined;
    }
    const op = OPS.find((o) => token.startsWith(o, at));
    const digits = token.slice(at + (op === undefined ? 0 : op.length));
    const year = field === "breach";
    if (
      op === undefined ||
      !isNumber(digits) ||
      (year && digits.length !== 4)
    ) {
      this.message = `${year ? "Not a year" : "Not a number"}: "${token}".`;
      return undefined;
    }
    const value = Number(digits);
    switch (field) {
      case "stealer":
        return (r) =>
          (r.status === "CHECKED" || r.status === "CLEAN") &&
          test(op, r.stealer, value);
      case "work":
        return (r) =>
          (r.status === "CHECKED" || r.status === "CLEAN") &&
          test(op, r.work, value);
      default:
        return (r) => {
          const y = latestYear(r);
          return y >= 0 && test(op, y, value);
        };
    }
  }
}

/** Never throws: text that does not parse gives a query with an `error`. */
export function parseQuery(text: string | undefined): RowQuery {
  if (text === undefined || isBlank(text)) return QUERY_NONE;
  if (text.length > MAX_LENGTH) return failed("The search is too long.");
  const parser = new Parser();
  const terms: Term[] = [];
  const lower = text.toLowerCase();
  const n = lower.length;
  let i = 0;
  while (i < n) {
    while (i < n && isSpace(lower.charAt(i))) i++;
    const start = i;
    while (i < n && !isSpace(lower.charAt(i))) i++;
    if (i > start) {
      const t = parser.term(lower.slice(start, i));
      if (t === undefined) return failed(parser.message);
      terms.push(t);
    }
  }
  return terms.length === 0 ? QUERY_NONE : query(terms, undefined);
}
