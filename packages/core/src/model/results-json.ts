import {
  type BreachSource,
  breachSource,
  type Finding,
  finding,
} from "../api/events";
import { oneLine } from "../api/text";

import { type DomainCard, domainCard, domainCardIsEmpty } from "./domain-card";
import {
  DOMAIN_HISTORY_EMPTY,
  type DomainHistory,
  historyEntry,
  historyIsEmpty,
  historyWith,
} from "./domain-history";
import { normalize, within } from "./host-names";
import {
  hostResult,
  type HostResult,
  MAX_PRIORITY,
  previous,
  type Previous,
} from "./host-result";
import { HOST_STATUSES, type HostStatus } from "./host-status";
import { type LoginPage, restoreLoginPage } from "./login-page";
import { MAX_ROWS } from "./result-store";
import { parseTriageStatus, triage } from "./triage";

// Results as saved in the project, one block per domain. A project file can come from anyone, so every row is checked on
// load. From format 3 on, fields this code does not know are skipped and an unknown status loads as Not checked yet, so a
// later plugin adds fields without a new format.
//
// 3: a header for the domain, and a row with an unknown status is kept. 2: background and remediation are numbers into
// "texts", one copy per distinct text. 1 kept them in each finding. Formats 1 and 2 are read only to move them to 3.
const VERSION = 3;
const UNREADABLE =
  "Hirdman Radar: saved results could not be read, starting empty";
const NEWER =
  "Hirdman Radar: saved results are from a newer plugin, starting empty";
/** One saved block past this many characters is not parsed: a project file can come from anyone. */
export const MAX_CHARS = 64 * 1024 * 1024;
/** The longest string a saved row may hold; finding texts are cut well below it. */
export const MAX_STRING = 20_000;
/** The deepest nesting the reader follows, so a forged row cannot exhaust the stack. */
const MAX_DEPTH = 255;
/** A check time further ahead than this counts as now. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;
const INT_MAX = 2_147_483_647;

// ---------------------------------------------------------------------------------------------------------------------
// Reading: a small pull reader for the lenient JSON the plugin wrote itself.

/** A number as written, so "1E0" is no plain index. */
class JsonNumber {
  constructor(readonly text: string) {}
}

/** A JSON value; `undefined` is the JSON null. */
type Json =
  undefined | boolean | string | JsonNumber | Json[] | Map<string, Json>;

/** The block, or one of its rows, cannot be read. */
class Unreadable extends Error {}

/** The row limit was reached: nothing more is read. */
class Stop extends Error {}

type Kind = "object" | "array" | "string" | "number" | "boolean" | "null";

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const LITERAL_END = /[\s/\\;#=,{}[\]:]/;

/**
 * Lenient on purpose: the plugin wrote this data itself, and a soft reader keeps older data loading. Comments, single
 * quotes, unquoted names and values and ";" between members are read; the import of foreign files is strict.
 */
class Reader {
  private pos = 0;
  private depth = 0;

  constructor(private readonly s: string) {}

  private fail(why: string): never {
    throw new Unreadable(`${why} at ${this.pos}`);
  }

  private ws(): void {
    const s = this.s;
    for (;;) {
      const c = s.charAt(this.pos);
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
        this.pos++;
      } else if (c === "#") {
        this.lineEnd();
      } else if (c === "/" && s.charAt(this.pos + 1) === "/") {
        this.lineEnd();
      } else if (c === "/" && s.charAt(this.pos + 1) === "*") {
        const end = s.indexOf("*/", this.pos + 2);
        if (end < 0) this.fail("unterminated comment");
        this.pos = end + 2;
      } else {
        return;
      }
    }
  }

  private lineEnd(): void {
    const end = this.s.indexOf("\n", this.pos);
    this.pos = end < 0 ? this.s.length : end + 1;
  }

  /** The end of the text, comments and white space left out. */
  atEnd(): boolean {
    this.ws();
    return this.pos >= this.s.length;
  }

  private literalEnd(): number {
    let i = this.pos;
    while (i < this.s.length && !LITERAL_END.test(this.s.charAt(i))) i++;
    return i;
  }

  /** What kind of value comes next; the value is not consumed. */
  peek(): Kind {
    this.ws();
    const c = this.s.charAt(this.pos);
    if (c === "{") return "object";
    if (c === "[") return "array";
    if (c === '"' || c === "'") return "string";
    const text = this.s.slice(this.pos, this.literalEnd());
    if (text === "") this.fail("a value is missing");
    if (NUMBER.test(text)) return "number";
    const lower = text.toLowerCase();
    if (lower === "true" || lower === "false") return "boolean";
    if (lower === "null") return "null";
    return "string";
  }

  private push(): void {
    if (this.depth >= MAX_DEPTH) this.fail("nested too deeply");
    this.depth++;
  }

  private expect(c: string): void {
    this.ws();
    if (this.s.charAt(this.pos) !== c) this.fail(`expected ${c}`);
    this.pos++;
  }

  private quoted(quote: string): string {
    const s = this.s;
    this.pos++;
    let out = "";
    for (;;) {
      let i = this.pos;
      while (i < s.length && s.charAt(i) !== quote && s.charAt(i) !== "\\") {
        i++;
      }
      if (i >= s.length) this.fail("unterminated string");
      out += s.slice(this.pos, i);
      this.pos = i + 1;
      if (s.charAt(i) === quote) return out;
      out += this.escape();
    }
  }

  private escape(): string {
    const c = this.s.charAt(this.pos++);
    switch (c) {
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "u": {
        const hex = this.s.slice(this.pos, this.pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("bad \\u escape");
        this.pos += 4;
        return String.fromCharCode(parseInt(hex, 16));
      }
      case '"':
      case "'":
      case "\\":
      case "/":
        return c;
      case "\n":
        return "\n";
      default:
        return this.fail("bad escape");
    }
  }

  /** A string value, quoted or not; a number or a keyword gives its text. */
  string(): string {
    const kind = this.peek();
    const c = this.s.charAt(this.pos);
    if (kind === "string" && (c === '"' || c === "'")) return this.quoted(c);
    if (kind === "object" || kind === "array") this.fail("expected a string");
    const end = this.literalEnd();
    const text = this.s.slice(this.pos, end);
    this.pos = end;
    return text;
  }

  /** The text of the number that comes next. */
  numberText(): string {
    if (this.peek() !== "number") this.fail("expected a number");
    return this.string();
  }

  private name(): string {
    this.ws();
    const c = this.s.charAt(this.pos);
    if (c === '"' || c === "'") return this.quoted(c);
    const end = this.literalEnd();
    const text = this.s.slice(this.pos, end);
    if (text === "") this.fail("a name is missing");
    this.pos = end;
    return text;
  }

  /** Reads an object; `member` gets each name and must read the value that follows it. */
  object(member: (name: string) => void): void {
    this.expect("{");
    this.push();
    this.ws();
    if (this.s.charAt(this.pos) === "}") {
      this.pos++;
      this.depth--;
      return;
    }
    for (;;) {
      const name = this.name();
      this.ws();
      const c = this.s.charAt(this.pos);
      if (c !== ":" && c !== "=") this.fail("expected :");
      this.pos++;
      if (c === "=" && this.s.charAt(this.pos) === ">") this.pos++;
      member(name);
      this.ws();
      const next = this.s.charAt(this.pos++);
      if (next === "}") break;
      if (next !== "," && next !== ";") this.fail("unterminated object");
    }
    this.depth--;
  }

  /** Reads an array; `item` must read one value each time. */
  array(item: () => void): void {
    this.expect("[");
    this.push();
    this.ws();
    if (this.s.charAt(this.pos) === "]") {
      this.pos++;
      this.depth--;
      return;
    }
    for (;;) {
      item();
      this.ws();
      const next = this.s.charAt(this.pos++);
      if (next === "]") break;
      if (next !== "," && next !== ";") this.fail("unterminated array");
    }
    this.depth--;
  }

  skip(): void {
    this.value({ long: false });
  }

  /**
   * One value as a small tree. A string or name longer than MAX_STRING sets `flag.long`; the row is then dropped. The
   * nesting limit bounds the depth.
   */
  value(flag: { long: boolean }): Json {
    switch (this.peek()) {
      case "object": {
        const o = new Map<string, Json>();
        this.object((name) => {
          if (name.length > MAX_STRING) flag.long = true;
          o.set(name, this.value(flag));
        });
        return o;
      }
      case "array": {
        const a: Json[] = [];
        this.array(() => a.push(this.value(flag)));
        return a;
      }
      case "string": {
        const s = this.string();
        if (s.length > MAX_STRING) flag.long = true;
        return s;
      }
      case "number":
        return new JsonNumber(this.string());
      case "boolean":
        return this.string().toLowerCase() === "true";
      case "null":
        this.string();
        return undefined;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The saved shapes, as the Gson reader of Burp read them: a wrong type in a field loses the row, a missing field is the
// default, a field it does not know is skipped.

interface SavedFinding {
  readonly kind: string | undefined;
  readonly severity: string | undefined;
  readonly confidence: string | undefined;
  readonly name: string | undefined;
  readonly detail: string | undefined;
  readonly background: Json | undefined;
  readonly remediation: Json | undefined;
  readonly review: Json | undefined;
}

interface SavedSource {
  readonly name: string | undefined;
  readonly date: string | undefined;
  readonly count: number;
}

interface SavedLogin {
  readonly kind: string | undefined;
  readonly label: string | undefined;
  readonly path: string | undefined;
}

interface SavedPrevious {
  readonly stealer: number;
  readonly work: number;
  readonly personal: number;
  readonly dbRecords: number;
  readonly checkedAt: string | undefined;
  readonly wholeDomain: Json | undefined;
}

interface SavedRow {
  readonly host: string | undefined;
  readonly domain: string | undefined;
  readonly status: string | undefined;
  readonly stealer: number;
  readonly work: number;
  readonly personal: number;
  readonly dbRecords: number;
  readonly findings: readonly (SavedFinding | undefined)[] | undefined;
  readonly checkedAt: string | undefined;
  readonly sources: readonly (SavedSource | undefined)[] | undefined;
  readonly login: SavedLogin | undefined;
  readonly replayed: boolean | undefined;
  readonly previous: SavedPrevious | undefined;
  readonly wholeDomain: Json | undefined;
  readonly priority: Json | undefined;
  readonly triage: Json | undefined;
  readonly note: Json | undefined;
}

type Fields = ReadonlyMap<string, Json>;

function wrong(): never {
  throw new Unreadable("a field has the wrong type");
}

function fields(v: Json | undefined): Fields | undefined {
  if (v === undefined) return undefined;
  return v instanceof Map ? v : wrong();
}

/** A string; a number or a flag gives its text, as the Gson reader did; null is none. */
function gsonString(v: Json | undefined): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "string") return v;
  if (v instanceof JsonNumber) return v.text;
  if (typeof v === "boolean") return String(v);
  return wrong();
}

/** A whole number to `max`; a decimal or a number too big is cut to a whole number in range, a text must be one. */
function gsonCount(v: Json | undefined, max: number): number {
  if (v === undefined) return 0;
  if (v instanceof JsonNumber) {
    const n = Math.trunc(Number(v.text));
    return Math.max(-max, Math.min(max, n));
  }
  if (typeof v === "string" && /^[+-]?\d{1,18}$/.test(v)) {
    const n = Number(v);
    if (Math.abs(n) > max) wrong();
    return n;
  }
  return wrong();
}

function gsonBool(v: Json | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return v.toLowerCase() === "true";
  return wrong();
}

function list<T>(
  v: Json | undefined,
  one: (f: Fields) => T,
): (T | undefined)[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) return wrong();
  return v.map((e) => {
    const f = fields(e);
    return f === undefined ? undefined : one(f);
  });
}

function savedFinding(f: Fields): SavedFinding {
  return {
    kind: gsonString(f.get("kind")),
    severity: gsonString(f.get("severity")),
    confidence: gsonString(f.get("confidence")),
    name: gsonString(f.get("name")),
    detail: gsonString(f.get("detail")),
    background: f.get("background"),
    remediation: f.get("remediation"),
    review: f.get("review"),
  };
}

function savedSource(f: Fields): SavedSource {
  return {
    name: gsonString(f.get("name")),
    date: gsonString(f.get("date")),
    count: gsonCount(f.get("count"), INT_MAX),
  };
}

function savedLogin(f: Fields): SavedLogin {
  return {
    kind: gsonString(f.get("kind")),
    label: gsonString(f.get("label")),
    path: gsonString(f.get("path")),
  };
}

function savedPrevious(f: Fields): SavedPrevious {
  return {
    stealer: gsonCount(f.get("stealer"), INT_MAX),
    work: gsonCount(f.get("work"), INT_MAX),
    personal: gsonCount(f.get("personal"), INT_MAX),
    dbRecords: gsonCount(f.get("db_records"), Number.MAX_SAFE_INTEGER),
    checkedAt: gsonString(f.get("checked_at")),
    wholeDomain: f.get("whole_domain"),
  };
}

function savedRow(f: Fields): SavedRow {
  const login = fields(f.get("login"));
  const before = fields(f.get("previous"));
  return {
    host: gsonString(f.get("host")),
    domain: gsonString(f.get("domain")),
    status: gsonString(f.get("status")),
    stealer: gsonCount(f.get("stealer"), INT_MAX),
    work: gsonCount(f.get("work"), INT_MAX),
    personal: gsonCount(f.get("personal"), INT_MAX),
    dbRecords: gsonCount(f.get("db_records"), Number.MAX_SAFE_INTEGER),
    findings: list(f.get("findings"), savedFinding),
    checkedAt: gsonString(f.get("checked_at")),
    sources: list(f.get("sources"), savedSource),
    login: login === undefined ? undefined : savedLogin(login),
    replayed: gsonBool(f.get("replayed")),
    previous: before === undefined ? undefined : savedPrevious(before),
    wholeDomain: f.get("whole_domain"),
    priority: f.get("priority"),
    triage: f.get("triage"),
    note: f.get("note"),
  };
}

function string(e: Json | undefined): string | undefined {
  return typeof e === "string" ? e : undefined;
}

/** A saved flag: true only for a JSON true; anything else, from a later plugin or a damaged file, is false. */
function truth(e: Json | undefined): boolean {
  return e === true;
}

/** A version or a text number: plain digits only, so exponents, fractions and huge values give -1. */
function index(e: Json | undefined): number {
  return e instanceof JsonNumber ? indexOf(e.text) : -1;
}

function indexOf(number: string): number {
  return /^\d{1,9}$/.test(number) ? Number.parseInt(number, 10) : -1;
}

/** The saved priority: a plain digit 0 to 3, anything else is no priority. */
function priority(e: Json | undefined): number | undefined {
  const p = index(e);
  return p >= 0 && p <= MAX_PRIORITY ? p : undefined;
}

/** The text itself (version 1) or its number in `texts`; anything else is no text. */
function text(
  e: Json | undefined,
  texts: readonly (string | undefined)[],
): string | undefined {
  if (typeof e === "string") return e;
  const i = index(e);
  return i >= 0 && i < texts.length ? texts[i] : undefined;
}

function statusOf(name: string | undefined): HostStatus | undefined {
  return HOST_STATUSES.find((s) => s === name);
}

const ISO_INSTANT =
  /^([+-]?\d{4,9})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2})(?::(\d{2}))?)$/i;

/** Milliseconds of an ISO-8601 instant with seconds, as Java's Instant.parse reads it; undefined when it is none. */
function parseInstant(s: string): number | undefined {
  const m = ISO_INSTANT.exec(s);
  if (m === null) return undefined;
  const [year, month, day, hour, minute, second] = [
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ] as [number, number, number, number, number, number];
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59) {
    return undefined;
  }
  if (second > 59) return undefined;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return undefined;
  const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(9, "0").slice(0, 3));
  d.setUTCHours(hour, minute, second, ms);
  let at = d.getTime();
  if (m[8] !== undefined) {
    const sign = m[8] === "-" ? -1 : 1;
    const hours = Number(m[9]);
    if (hours > 18) return undefined;
    const offset =
      hours * 3_600_000 + Number(m[10]) * 60_000 + Number(m[11] ?? 0) * 1000;
    at -= sign * offset;
  }
  return Number.isNaN(at) ? undefined : at;
}

/** A check time far in the future would keep the host from ever being checked again, so it counts as now. */
function instant(s: string | undefined, nowMs: number): number | undefined {
  if (s === undefined) return undefined;
  const t = parseInstant(s);
  if (t === undefined) return undefined;
  return t > nowMs + CLOCK_SLACK_MS ? nowMs : t;
}

function restoredPrevious(
  p: SavedPrevious | undefined,
  nowMs: number,
): Previous | undefined {
  return p === undefined
    ? undefined
    : previous(
        p.stealer,
        p.work,
        p.personal,
        p.dbRecords,
        instant(p.checkedAt, nowMs),
        truth(p.wholeDomain),
      );
}

function restoredLogin(l: SavedLogin | undefined): LoginPage | undefined {
  if (l === undefined) return undefined;
  if (l.kind === undefined || l.label === undefined || l.path === undefined) {
    return undefined;
  }
  return restoreLoginPage(l.kind, l.label, l.path);
}

function restoredSources(
  sources: readonly (SavedSource | undefined)[] | undefined,
): BreachSource[] {
  return (sources ?? [])
    .filter((s): s is SavedSource => s !== undefined)
    .map((s) => breachSource(s.name, s.date, s.count));
}

/** `tolerant`: an unknown status loads as FOUND instead of losing the row. */
function row(
  el: Json,
  texts: readonly (string | undefined)[],
  tolerant: boolean,
  nowMs: number,
): HostResult | undefined {
  const f = el instanceof Map ? el : undefined;
  if (f === undefined) return undefined;
  let r: SavedRow;
  try {
    r = savedRow(f);
  } catch (e) {
    if (e instanceof Unreadable) return undefined;
    throw e;
  }
  const host = normalize(r.host);
  const domain = normalize(r.domain);
  const status =
    tolerant && r.status !== undefined
      ? (statusOf(r.status) ?? "FOUND")
      : statusOf(r.status);
  if (
    host === undefined ||
    domain === undefined ||
    status === undefined ||
    !within(host, domain)
  ) {
    return undefined;
  }
  const login = restoredLogin(r.login);
  // A host never checked has nothing to compare with.
  const before =
    status === "FOUND" ? undefined : restoredPrevious(r.previous, nowMs);
  const common = {
    host,
    domain,
    status,
    checkedAt: instant(r.checkedAt, nowMs),
    login,
    previous: before,
    priority: priority(r.priority),
    triage: triage(parseTriageStatus(string(r.triage)), string(r.note) ?? ""),
  };
  // Rows without a successful check carry no numbers, whatever the file says.
  if (status === "FOUND" || status === "NOT_CHECKED") {
    return hostResult(common);
  }
  const findings: Finding[] = (r.findings ?? [])
    .filter((x): x is SavedFinding => x !== undefined)
    .map((x) =>
      finding({
        kind: x.kind,
        severity: x.severity,
        confidence: x.confidence,
        name: x.name,
        detail: x.detail,
        background: text(x.background, texts),
        remediation: text(x.remediation, texts),
        review: text(x.review, texts),
      }),
    );
  return hostResult({
    ...common,
    stealer: Math.max(0, r.stealer),
    work: Math.max(0, r.work),
    personal: Math.max(0, r.personal),
    dbRecords: Math.max(0, r.dbRecords),
    findings,
    sources: restoredSources(r.sources),
    replayed: r.replayed === true,
    wholeDomain: truth(r.wholeDomain),
  });
}

/** A saved count: plain digits only, so signs, fractions, exponents and quoted numbers are no count. */
function count(r: Reader): number | undefined {
  if (r.peek() !== "number") {
    r.skip();
    return undefined;
  }
  const n = r.numberText();
  return /^\d{1,15}$/.test(n) ? Number(n) : undefined;
}

function cardOf(r: Reader): DomainCard {
  let emails: number | undefined;
  let urls: number | undefined;
  let found: number | undefined;
  let checked: number | undefined;
  let risk: string | undefined;
  r.object((name) => {
    switch (name) {
      case "emails":
        emails = count(r);
        break;
      case "urls":
        urls = count(r);
        break;
      case "found":
        found = count(r);
        break;
      case "checked":
        checked = count(r);
        break;
      case "risk":
        if (r.peek() === "string") {
          const w = r.string();
          risk = w.length <= MAX_STRING ? oneLine(w) : undefined;
        } else {
          r.skip();
        }
        break;
      default:
        r.skip();
    }
  });
  return domainCard({
    emails,
    urls,
    risk,
    found: found === undefined ? undefined : Math.min(found, INT_MAX),
    checked: checked === undefined ? undefined : Math.min(checked, INT_MAX),
  });
}

/** The saved checks, each one that reads; a value that is no check is skipped, the last MAX_HISTORY are kept. */
function historyOf(r: Reader): DomainHistory {
  let history = DOMAIN_HISTORY_EMPTY;
  r.array(() => {
    if (r.peek() !== "object") {
      r.skip();
      return;
    }
    let at: number | undefined;
    const n: (number | undefined)[] = new Array<number | undefined>(7).fill(
      undefined,
    );
    r.object((name) => {
      switch (name) {
        case "at":
          if (r.peek() === "string") at = parseInstant(r.string());
          else r.skip();
          break;
        case "hosts":
          n[0] = count(r);
          break;
        case "leaks":
          n[1] = count(r);
          break;
        case "high":
          n[2] = count(r);
          break;
        case "stealer":
          n[3] = count(r);
          break;
        case "work":
          n[4] = count(r);
          break;
        case "personal":
          n[5] = count(r);
          break;
        case "db_records":
          n[6] = count(r);
          break;
        default:
          r.skip();
      }
    });
    if (at !== undefined && n.every((x) => x !== undefined)) {
      const [a, b, c, d, e, f, g] = n as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      history = historyWith(
        history,
        historyEntry(
          at,
          Math.min(a, INT_MAX),
          Math.min(b, INT_MAX),
          Math.min(c, INT_MAX),
          d,
          e,
          f,
          g,
        ),
      );
    }
  });
  return history;
}

/** What a header says about its domain: the card of the last scan and the totals of the last checks, each optional. */
interface Headed {
  readonly domain: string;
  readonly card: DomainCard | undefined;
  readonly history: DomainHistory;
}

/** The header of a block, read as a stream; undefined when there is none or it is not one: a later plugin may say more. */
function headerOf(r: Reader): Headed | undefined {
  if (r.peek() !== "object") {
    r.skip();
    return undefined;
  }
  let domain: string | undefined;
  let card: DomainCard | undefined;
  let history = DOMAIN_HISTORY_EMPTY;
  r.object((name) => {
    const kind = r.peek();
    if (name === "history" && kind === "array") {
      history = historyOf(r);
    } else if (name === "domain" && kind === "string") {
      const d = r.string();
      domain = d.length <= MAX_STRING ? d : undefined;
    } else if (name === "card" && kind === "object") {
      card = cardOf(r);
    } else {
      r.skip();
    }
  });
  const normal = domain === undefined ? undefined : normalize(domain);
  const kept = card === undefined || domainCardIsEmpty(card) ? undefined : card;
  if (normal === undefined || (kept === undefined && historyIsEmpty(history))) {
    return undefined;
  }
  return { domain: normal, card: kept, history };
}

/** The shared texts; one past MAX_STRING, or not a string, is no text. */
function textsOf(r: Reader): (string | undefined)[] {
  if (r.peek() !== "array") {
    r.skip();
    return [];
  }
  const out: (string | undefined)[] = [];
  r.array(() => {
    if (r.peek() === "string") {
      const s = r.string();
      out.push(s.length <= MAX_STRING ? s : undefined);
    } else {
      r.skip();
      out.push(undefined);
    }
  });
  return out;
}

/**
 * One saved block, read as a stream: the text is never held as a tree, only one row at a time. The plugin writes v,
 * texts, hosts in that order and its rows are read in one pass; rows that come before their version or texts are read in
 * a second pass. Rows are kept until the whole block has been read, so a broken block adds none. Reading stops at the
 * row limit.
 */
class Block {
  version = -1;
  private texts: (string | undefined)[] | undefined;
  /** How many "hosts" keys the block has; the last one counts, as in any JSON reader. */
  private hostsKeys = 0;
  hostsArray = false;
  /** Whether `rows` came from the last hosts list, with the version and texts that are final. */
  private rowsRead = false;
  readonly rows: HostResult[] = [];
  header: Headed | undefined;
  skipped = 0;
  full = false;

  constructor(
    private readonly room: number,
    private readonly nowMs: number,
  ) {}

  read(json: string): void {
    const r = new Reader(json);
    if (r.peek() !== "object") throw new Unreadable("not an object");
    try {
      r.object((name) => {
        switch (name) {
          case "v":
            if (r.peek() === "number") {
              this.version = indexOf(r.numberText());
            } else {
              r.skip();
              this.version = -1;
            }
            this.rowsRead = false;
            break;
          case "texts":
            this.texts = textsOf(r);
            this.rowsRead = false;
            break;
          case "header":
            this.header = headerOf(r);
            break;
          case "hosts":
            this.hostsKeys++;
            this.hostsArray = r.peek() === "array";
            this.rowsRead =
              this.hostsArray && this.readable() && this.texts !== undefined;
            if (this.rowsRead) this.readRows(r);
            else r.skip();
            break;
          default:
            r.skip();
        }
      });
    } catch (e) {
      if (e instanceof Stop) return;
      throw e;
    }
    if (!r.atEnd()) throw new Unreadable("more after the block");
    if (!this.rowsRead && this.hostsArray && this.readable()) this.again(json);
  }

  private readable(): boolean {
    return this.version >= 1 && this.version <= VERSION;
  }

  /** The second pass: straight to the last hosts list, now that the version and texts are known. */
  private again(json: string): void {
    const r = new Reader(json);
    let seen = 0;
    try {
      r.object((name) => {
        if (name === "hosts" && ++seen === this.hostsKeys) {
          this.readRows(r);
          throw new Stop();
        }
        r.skip();
      });
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
    }
  }

  private readRows(r: Reader): void {
    this.rows.length = 0;
    this.skipped = 0;
    const known = this.texts ?? [];
    r.array(() => {
      const flag = { long: false };
      const el = r.value(flag);
      const loaded = flag.long
        ? undefined
        : row(el, known, this.version >= 3, this.nowMs);
      if (loaded === undefined) {
        this.skipped++;
      } else if (this.rows.length >= this.room) {
        this.full = true;
        throw new Stop();
      } else {
        this.rows.push(loaded);
      }
    });
  }
}

/** What a saved block holds: the rows, and the card and history of its domain; `errors` are lines for the plugin's log. */
export interface ProjectBlock {
  readonly rows: HostResult[];
  readonly cards: ReadonlyMap<string, DomainCard>;
  readonly histories: ReadonlyMap<string, DomainHistory>;
  readonly errors: string[];
}

export interface ReadOptions {
  /** The block saved under this domain: a header that names another domain gives no card and no history. */
  readonly domain?: string;
  /** One block past this many characters is not parsed. */
  readonly maxChars?: number;
  /** Rows a project loads in all. */
  readonly maxRows?: number;
  /** Rows the project already holds; they count against `maxRows`. */
  readonly held?: number;
}

/**
 * Reads a block saved by `rowsToJson`, or by any version of the plugin before it (formats 1, 2 and 3). Never throws:
 * unreadable data gives no rows and one line in `errors`. A check time further ahead of `nowMs` than a few minutes
 * counts as `nowMs`.
 */
export function rowsFromJson(
  json: string | undefined,
  nowMs: number,
  options: ReadOptions = {},
): ProjectBlock {
  const out: ProjectBlock = {
    rows: [],
    cards: new Map<string, DomainCard>(),
    histories: new Map<string, DomainHistory>(),
    errors: [],
  };
  if (json === undefined || json.trim() === "") return out;
  const maxChars = options.maxChars ?? MAX_CHARS;
  const maxRows = options.maxRows ?? MAX_ROWS;
  if (json.length > maxChars) {
    out.errors.push(
      `Hirdman Radar: saved results are too large to load (${json.length} characters), starting empty`,
    );
    return out;
  }
  const block = new Block(maxRows - (options.held ?? 0), nowMs);
  try {
    block.read(json);
  } catch (e) {
    if (e instanceof Unreadable) {
      out.errors.push(UNREADABLE);
      return out;
    }
    throw e;
  }
  if (block.version > VERSION) {
    out.errors.push(NEWER);
    return out;
  }
  if (block.version < 1 || !block.hostsArray) {
    out.errors.push(UNREADABLE);
    return out;
  }
  out.rows.push(...block.rows);
  const h = block.header;
  if (
    h !== undefined &&
    (options.domain === undefined || options.domain === h.domain)
  ) {
    if (h.card !== undefined) {
      (out.cards as Map<string, DomainCard>).set(h.domain, h.card);
    }
    (out.histories as Map<string, DomainHistory>).set(h.domain, h.history);
  }
  if (block.skipped > 0) {
    out.errors.push(
      `Hirdman Radar: skipped ${block.skipped} saved rows that could not be read`,
    );
  }
  if (block.full) {
    out.errors.push(
      `Hirdman Radar: the project holds more saved rows than the plugin loads (${maxRows}), the rest were left out`,
    );
  }
  return out;
}

/**
 * One row from `rowToJson`: undefined when the text is no row that can be read. A row saved by the plugin is always read
 * as format 3, so an unknown status loads as Not checked yet.
 */
export function rowFromJson(
  json: string,
  nowMs: number,
): HostResult | undefined {
  const r = new Reader(json);
  try {
    const flag = { long: false };
    const el = r.value(flag);
    if (flag.long || !r.atEnd()) return undefined;
    return row(el, [], true, nowMs);
  } catch (e) {
    if (e instanceof Unreadable) return undefined;
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing: the bytes of Burp's Gson writer, so a project of either plugin reads the other's blocks.

/** A JSON string as Gson wrote it with HTML escaping off: the line and paragraph separators are escaped too. */
function q(s: string): string {
  return JSON.stringify(s)
    .replaceAll(" ", "\\u2028")
    .replaceAll(" ", "\\u2029");
}

/** An instant as Java's Instant.toString writes it: whole seconds have no fraction, others three digits. */
function iso(ms: number): string {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

type Member = string | undefined;

function object(members: readonly Member[]): string {
  return `{${members.filter((m) => m !== undefined).join(",")}}`;
}

function member(name: string, value: string | undefined): Member {
  return value === undefined ? undefined : `${q(name)}:${value}`;
}

function str(name: string, value: string | undefined): Member {
  return member(name, value === undefined ? undefined : q(value));
}

function whole(name: string, value: number): Member {
  return member(name, String(value));
}

function array(items: readonly string[]): string {
  return `[${items.join(",")}]`;
}

/** The number of a text in the shared table, added at the end when it is new; a row on its own keeps the text. */
function shared(
  name: string,
  value: string | undefined,
  texts: Map<string, number> | undefined,
): Member {
  if (value === undefined) return undefined;
  if (texts === undefined) return str(name, value);
  let i = texts.get(value);
  if (i === undefined) {
    i = texts.size;
    texts.set(value, i);
  }
  return whole(name, i);
}

function findingObject(
  f: Finding,
  texts: Map<string, number> | undefined,
): string {
  return object([
    str("kind", f.kind),
    str("severity", f.severity),
    str("confidence", f.confidence),
    str("name", f.name),
    str("detail", f.detail),
    shared("background", f.background, texts),
    shared("remediation", f.remediation, texts),
    shared("review", f.review, texts),
  ]);
}

function previousObject(p: Previous): string {
  return object([
    whole("stealer", p.stealer),
    whole("work", p.work),
    whole("personal", p.personal),
    whole("db_records", p.dbRecords),
    str("checked_at", p.checkedAt === undefined ? undefined : iso(p.checkedAt)),
    p.wholeDomain ? member("whole_domain", "true") : undefined,
  ]);
}

function rowObject(
  r: HostResult,
  texts: Map<string, number> | undefined,
): string {
  return object([
    str("host", r.host),
    str("domain", r.domain),
    str("status", r.status),
    whole("stealer", r.stealer),
    whole("work", r.work),
    whole("personal", r.personal),
    whole("db_records", r.dbRecords),
    member("findings", array(r.findings.map((f) => findingObject(f, texts)))),
    str("checked_at", r.checkedAt === undefined ? undefined : iso(r.checkedAt)),
    member(
      "sources",
      array(
        r.sources.map((s) =>
          object([
            str("name", s.name),
            str("date", s.date),
            whole("count", s.count),
          ]),
        ),
      ),
    ),
    r.login === undefined
      ? undefined
      : member(
          "login",
          object([
            str("kind", r.login.kind),
            str("label", r.login.label),
            str("path", r.login.path),
          ]),
        ),
    r.replayed ? member("replayed", "true") : undefined,
    r.previous === undefined
      ? undefined
      : member("previous", previousObject(r.previous)),
    r.wholeDomain ? member("whole_domain", "true") : undefined,
    r.priority === undefined ? undefined : whole("priority", r.priority),
    r.triage.status === "NEW" ? undefined : str("triage", r.triage.status),
    r.triage.note === "" ? undefined : str("note", r.triage.note),
  ]);
}

function headerObject(
  rows: readonly HostResult[],
  cards: ReadonlyMap<string, DomainCard>,
  histories: ReadonlyMap<string, DomainHistory>,
): string {
  const first = rows[0];
  if (first === undefined) return "{}";
  const card = cards.get(first.domain);
  const kept = card === undefined || domainCardIsEmpty(card) ? undefined : card;
  const entries = histories.get(first.domain)?.entries ?? [];
  if (kept === undefined && entries.length === 0) return "{}";
  return object([
    str("domain", first.domain),
    kept === undefined
      ? undefined
      : member(
          "card",
          object([
            kept.emails === undefined
              ? undefined
              : whole("emails", kept.emails),
            kept.urls === undefined ? undefined : whole("urls", kept.urls),
            str("risk", kept.risk),
            kept.found === undefined ? undefined : whole("found", kept.found),
            kept.checked === undefined
              ? undefined
              : whole("checked", kept.checked),
          ]),
        ),
    entries.length === 0
      ? undefined
      : member(
          "history",
          array(
            entries.map((e) =>
              object([
                str("at", iso(e.at)),
                whole("hosts", e.hosts),
                whole("leaks", e.leaks),
                whole("high", e.high),
                whole("stealer", e.stealer),
                whole("work", e.work),
                whole("personal", e.personal),
                whole("db_records", e.dbRecords),
              ]),
            ),
          ),
        ),
  ]);
}

/**
 * The block of one domain's rows, with the card and the history of the domain of the first row when there are any
 * (format 3). Finding texts that repeat are written once, in "texts". Times are ISO-8601 strings, as Burp wrote them.
 */
export function rowsToJson(
  rows: readonly HostResult[],
  cards: ReadonlyMap<string, DomainCard>,
  histories: ReadonlyMap<string, DomainHistory>,
): string {
  const texts = new Map<string, number>();
  const hosts = rows.map((r) => rowObject(r, texts));
  return (
    `{"v":${VERSION},"header":${headerObject(rows, cards, histories)},` +
    `"texts":${array([...texts.keys()].map(q))},"hosts":${array(hosts)}}`
  );
}

/** One row as a JSON object that holds all its texts; for a store that keeps one row per record. */
export function rowToJson(row: HostResult): string {
  return rowObject(row, undefined);
}
