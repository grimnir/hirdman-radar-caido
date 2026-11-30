import {
  breachSource,
  type BreachSource,
  finding,
  type Finding,
} from "../api/events";
import { oneLine } from "../api/text";
import {
  type DomainCard,
  domainCard,
  domainCardIsEmpty,
} from "../model/domain-card";
import { normalize, within } from "../model/host-names";
import {
  hostResult,
  type HostResult,
  MAX_PRIORITY,
  previous,
  type Previous,
} from "../model/host-result";
import {
  HOST_STATUSES,
  type HostStatus,
  hostStatusCode,
  hostStatusLabel,
} from "../model/host-status";
import { type Json, JsonNumber, Reader } from "../model/json-reader";
import {
  exportedLoginPage,
  knownLoginType,
  type LoginPage,
} from "../model/login-page";
import { MAX_ROWS } from "../model/result-store";
import { riskCode, riskLabel, RISKS } from "../model/risk";
import { triageStatusByCode } from "../model/triage";

import { EXPORT_SCHEMA } from "./export";

// Reads a JSON file of exportJson back into rows (ResultsImport of Burp 0.3.0). The file can come from anyone, so it is all
// or nothing: any field the export does not write, or writes otherwise, refuses the whole file. Two kinds of file are read:
// one without "schema" is a 0.2 export, whose status, risk and login page are labels, and one of a schema above the current
// is read tolerantly. A tolerant read skips unknown fields, rows with an unknown status or risk, and unknown login pages
// (the row stays), and lists them. Values of the fields this version knows are checked the same in every case. Server
// texts are not in the export, so imported findings have none.

/** Far above any export: one host takes well under a kilobyte. */
export const IMPORT_MAX_CHARS = 32 * 1024 * 1024;
/** As many rows as a project loads. */
export const IMPORT_MAX_HOSTS = MAX_ROWS;
/** The export writes one-line texts of at most 300 characters. */
export const IMPORT_MAX_TEXT = 1_000;
/** How many skipped fields and rows are named in the summary; the rest are only counted. */
export const IMPORT_MAX_NOTES = 10;
/** A check time this far past now is a wrong clock, not a check. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;
const MAX_FIELD_SHOWN = 40;
const INT_MAX = 2_147_483_647;

const TOP = new Set([
  "tool",
  // Written by the Caido plugin next to the tool name.
  "app",
  "schema",
  "version",
  "exported_at",
  "domain",
  "report_url",
  "note",
  "domain_card",
  "hosts",
]);
const HOST = new Set([
  "host",
  "domain",
  "status",
  "risk",
  "in_scope",
  "stealer",
  "work_accounts",
  "personal_accounts",
  "db_records",
  "db_whole_domain",
  "priority",
  "latest_breach",
  "login_page",
  "breach_sources",
  "checked_at",
  "findings",
  "previous",
  "triage",
  "note",
]);
const COUNTS = ["stealer", "work_accounts", "personal_accounts", "db_records"];
const FINDING = new Set(["name", "severity", "confidence", "kind"]);
const SOURCE = new Set(["name", "date", "count"]);
const LOGIN = new Set(["type", "path"]);
const PREVIOUS = new Set([
  "stealer",
  "work_accounts",
  "personal_accounts",
  "db_records",
  "db_whole_domain",
  "checked_at",
]);

/** Why a file was not imported, in words for the user. */
export class ImportRefused extends Error {}

/**
 * The rows of a file in file order, and what a newer file had that this version skipped: `skipped` counts it all, `notes`
 * names the first IMPORT_MAX_NOTES.
 */
export interface ImportResult {
  readonly rows: readonly HostResult[];
  readonly notes: readonly string[];
  readonly skipped: number;
  readonly domain: string | undefined;
  readonly card: DomainCard | undefined;
}

type Obj = ReadonlyMap<string, Json>;

const ISO_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/** An ISO-8601 instant with Z or an offset, in epoch milliseconds, or undefined when it is not one. */
function parseInstant(s: string): number | undefined {
  const m = ISO_INSTANT.exec(s);
  if (m === null) return undefined;
  const [year, month, day, hour, minute, second] = m
    .slice(1, 7)
    .map((x) => Number(x)) as [number, number, number, number, number, number];
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, 0);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return undefined;
  }
  const millis = Number((m[7] ?? "").slice(0, 3).padEnd(3, "0"));
  let offset = 0;
  const z = m[8] ?? "Z";
  if (z !== "Z") {
    const h = Number(z.slice(1, 3));
    const min = Number(z.slice(4, 6));
    if (h > 18 || min > 59) return undefined;
    offset = (z.startsWith("-") ? -1 : 1) * (h * 60 + min) * 60_000;
  }
  return d.getTime() + millis - offset;
}

/** Strict JSON, one value and nothing after it. The lenient reader of the project block reads it once it is known strict. */
function parseStrict(text: string): { value: Json } | undefined {
  try {
    JSON.parse(text);
    const reader = new Reader(text);
    const value = reader.value({ long: false });
    return reader.atEnd() ? { value } : undefined;
  } catch {
    return undefined;
  }
}

/** A name from the file, quoted, on one line and cut short. */
function quote(s: string | undefined): string {
  const line = oneLine(s ?? "");
  return `"${line.length > MAX_FIELD_SHOWN ? `${line.slice(0, MAX_FIELD_SHOWN)}...` : line}"`;
}

function present(o: Obj, name: string): boolean {
  return o.get(name) !== undefined;
}

/** A string field, or undefined when absent or null. */
function text(o: Obj, name: string, at: string): string | undefined {
  const v = o.get(name);
  if (v === undefined) return undefined;
  if (typeof v !== "string")
    throw new ImportRefused(`${at}${name} is not text`);
  if (v.length > IMPORT_MAX_TEXT) {
    throw new ImportRefused(`${at}${name} is too long`);
  }
  return v;
}

/** A text shown on the page: one plain line, as the export writes it. */
function line(o: Obj, name: string, at: string): string | undefined {
  const t = text(o, name, at);
  return t === undefined ? undefined : oneLine(t);
}

/**
 * A required count: plain digits only, so signs, fractions, exponents and quoted numbers are refused. A count past what a
 * number holds exactly (16 digits) is refused as one past `max`.
 */
function count(o: Obj, name: string, at: string, max: number): number {
  const v = o.get(name);
  if (v === undefined) throw new ImportRefused(`${at}${name} is missing`);
  if (v instanceof JsonNumber && /^\d{1,16}$/.test(v.text)) {
    const n = Number(v.text);
    if (n <= max) return n;
  }
  throw new ImportRefused(`${at}${name} is not a whole number of 0 or more`);
}

/** A required count that fits an int. */
function intCount(o: Obj, name: string, at: string): number {
  return count(o, name, at, INT_MAX);
}

/** An optional true or false; absent counts as false. */
function flag(o: Obj, name: string, at: string): boolean {
  const v = o.get(name);
  if (v === undefined) return false;
  if (typeof v === "boolean") return v;
  throw new ImportRefused(`${at}${name} is not true or false`);
}

/** 0 for a file without a schema (0.2), else the schema, which is at least 2. */
function schemaOf(root: Obj): number {
  if (!root.has("schema")) return 0;
  const v = root.get("schema");
  if (v instanceof JsonNumber && /^\d{1,10}$/.test(v.text)) {
    const n = Number(v.text);
    if (n >= EXPORT_SCHEMA && n <= INT_MAX) return n;
  }
  throw new ImportRefused("schema is not a whole number of 2 or more");
}

/** The domain card of the file; a part that is not a plain count or text is left out. */
function cardOf(root: Obj): DomainCard | undefined {
  const c = root.get("domain_card");
  if (!(c instanceof Map)) return undefined;
  const number = (v: Json | undefined): number | undefined =>
    v instanceof JsonNumber && /^\d{1,15}$/.test(v.text)
      ? Number(v.text)
      : undefined;
  const risk = c.get("risk");
  const found = number(c.get("subdomains_found"));
  const checked = number(c.get("subdomains_checked"));
  const card = domainCard({
    emails: number(c.get("emails")),
    urls: number(c.get("urls")),
    risk: typeof risk === "string" ? oneLine(risk) : undefined,
    found: found === undefined ? undefined : Math.min(found, INT_MAX),
    checked: checked === undefined ? undefined : Math.min(checked, INT_MAX),
  });
  return domainCardIsEmpty(card) ? undefined : card;
}

class Import {
  readonly notes: string[] = [];
  skipped = 0;

  constructor(
    private readonly nowMs: number,
    /** A file of a newer schema: unknown fields and rows are skipped, not refused. */
    private readonly tolerant: boolean,
    /** A file of 0.2: labels in place of codes. */
    private readonly legacy: boolean,
  ) {}

  read(root: Obj, maxHosts: number): ImportResult {
    this.known(root, TOP, "");
    const hosts = root.get("hosts");
    if (!Array.isArray(hosts))
      throw new ImportRefused("the file has no host list");
    for (const name of [
      "version",
      "exported_at",
      "domain",
      "report_url",
      "note",
    ]) {
      text(root, name, "");
    }
    if (hosts.length > maxHosts) {
      throw new ImportRefused(`the file has more than ${maxHosts} hosts`);
    }
    const rows: HostResult[] = [];
    const seen = new Map<string, number>();
    hosts.forEach((h, i) => {
      const row = this.host(h, i + 1, seen);
      if (row !== undefined) rows.push(row);
    });
    const d = root.get("domain");
    return {
      rows,
      notes: [...this.notes],
      skipped: this.skipped,
      domain: typeof d === "string" ? normalize(d) : undefined,
      card: cardOf(root),
    };
  }

  /** The row, or undefined when a tolerant read skips it. */
  private host(
    el: Json,
    n: number,
    seen: Map<string, number>,
  ): HostResult | undefined {
    if (!(el instanceof Map))
      throw new ImportRefused(`host ${n} is not an object`);
    const o: Obj = el;
    const rawHost = text(o, "host", `host ${n}: `);
    const host = normalize(rawHost);
    if (host === undefined) {
      throw new ImportRefused(
        `host ${n}: host ${quote(rawHost)} is not a host name`,
      );
    }
    const first = seen.get(host);
    if (first !== undefined)
      throw new ImportRefused(`host ${n} repeats host ${first}`);
    seen.set(host, n);
    const at = `host ${n} (${host}): `;
    const rawDomain = text(o, "domain", at);
    const domain = normalize(rawDomain);
    if (domain === undefined) {
      throw new ImportRefused(
        `${at}domain ${quote(rawDomain)} is not a host name`,
      );
    }
    if (!within(host, domain)) {
      throw new ImportRefused(`${at}host is not under its domain ${domain}`);
    }
    const statusText = text(o, "status", at);
    const status = this.status(statusText);
    if (status === undefined) {
      return this.skipRow(`${at}unknown status ${quote(statusText)}`);
    }
    if (!this.riskKnown(text(o, "risk", at))) {
      return this.skipRow(`${at}risk is not a risk`);
    }
    this.known(o, HOST, at);
    // The reviewer's triage is read for its shape only: a project keeps its own, and an import never replaces it.
    const triage = text(o, "triage", at);
    if (
      triage !== undefined &&
      triageStatusByCode(triage) === undefined &&
      !this.tolerant
    ) {
      throw new ImportRefused(`${at}triage is not a status`);
    }
    text(o, "note", at);
    if (present(o, "in_scope") && typeof o.get("in_scope") !== "boolean") {
      throw new ImportRefused(`${at}in_scope is not true or false`);
    }
    text(o, "latest_breach", at);
    const checkedAt = this.time(o, "checked_at", at);
    const login = this.login(o, at);
    const findings = this.findings(o, at);
    const sources = this.sources(o, at);
    const before = this.previous(o, at);

    if (status === "FOUND" || status === "NOT_CHECKED") {
      const what =
        status === "FOUND" ? "a host not checked yet" : "a failed check";
      if (COUNTS.some((c) => present(o, c))) {
        throw new ImportRefused(`${at}${what} has no counts`);
      }
      if (findings.length > 0)
        throw new ImportRefused(`${at}${what} has no findings`);
      if (sources.length > 0) {
        throw new ImportRefused(`${at}${what} has no breach sources`);
      }
      if (
        status === "FOUND" &&
        (checkedAt !== undefined || before !== undefined)
      ) {
        throw new ImportRefused(
          `${at}${what} has no check time and no previous check`,
        );
      }
      return hostResult({
        host,
        domain,
        status,
        checkedAt,
        login,
        previous: before,
        priority: this.priority(o, at),
      });
    }
    if (status === "CHECKED" && findings.length === 0) {
      throw new ImportRefused(
        `${at}status says leaks found but the host has no findings`,
      );
    }
    if (status === "CLEAN" && findings.length > 0) {
      throw new ImportRefused(
        `${at}status says nothing found but the host has findings`,
      );
    }
    const stealer = intCount(o, "stealer", at);
    const work = intCount(o, "work_accounts", at);
    const personal = intCount(o, "personal_accounts", at);
    // A count a number holds exactly: Burp read up to a long, a project of ours never holds more.
    const dbRecords = count(o, "db_records", at, Number.MAX_SAFE_INTEGER);
    const wholeDomain = flag(o, "db_whole_domain", at);
    return hostResult({
      host,
      domain,
      status,
      stealer,
      work,
      personal,
      dbRecords,
      findings,
      checkedAt,
      sources,
      login,
      previous: before,
      wholeDomain,
      priority: this.priority(o, at),
    });
  }

  /** A tolerant read skips the row and says why; any other read refuses the file. */
  private skipRow(why: string): undefined {
    if (!this.tolerant) throw new ImportRefused(why);
    this.note(why);
    return undefined;
  }

  private note(what: string): void {
    this.skipped++;
    if (this.notes.length < IMPORT_MAX_NOTES) this.notes.push(what);
  }

  /** The status of a code, or of a label in a file of 0.2; undefined when it is neither. */
  private status(value: string | undefined): HostStatus | undefined {
    return HOST_STATUSES.find(
      (s) => (this.legacy ? hostStatusLabel(s) : hostStatusCode(s)) === value,
    );
  }

  /** No risk, or a code (a label in a file of 0.2) of a risk a host can have. */
  private riskKnown(value: string | undefined): boolean {
    if (value === undefined) return true;
    return RISKS.some(
      (r) =>
        r !== "NONE" && (this.legacy ? riskLabel(r) : riskCode(r)) === value,
    );
  }

  private findings(o: Obj, at: string): Finding[] {
    if (!present(o, "findings")) return [];
    const list = o.get("findings");
    if (!Array.isArray(list))
      throw new ImportRefused(`${at}findings is not a list`);
    const out: Finding[] = [];
    list.forEach((el, i) => {
      const label = `${at}finding ${i + 1}`;
      if (!(el instanceof Map))
        throw new ImportRefused(`${label} is not an object`);
      const f: Obj = el;
      const fat = `${label}: `;
      this.known(f, FINDING, fat);
      const kind = line(f, "kind", fat);
      const severity = line(f, "severity", fat);
      const confidence = line(f, "confidence", fat);
      const name = line(f, "name", fat);
      out.push(finding({ kind, severity, confidence, name }));
    });
    return out;
  }

  private sources(o: Obj, at: string): BreachSource[] {
    if (!present(o, "breach_sources")) return [];
    const sat = `${at}breach_sources: `;
    const list = o.get("breach_sources");
    if (!Array.isArray(list)) {
      throw new ImportRefused(`${at}breach_sources is not a list`);
    }
    return list.map((el) => {
      if (!(el instanceof Map))
        throw new ImportRefused(`${sat}an entry is not an object`);
      const s: Obj = el;
      this.known(s, SOURCE, sat);
      const name = line(s, "name", sat);
      const date = text(s, "date", sat);
      return breachSource(name, date, intCount(s, "count", sat));
    });
  }

  private login(o: Obj, at: string): LoginPage | undefined {
    if (!present(o, "login_page")) return undefined;
    const lat = `${at}login_page: `;
    const l = o.get("login_page");
    if (!(l instanceof Map))
      throw new ImportRefused(`${at}login_page is not an object`);
    this.known(l, LOGIN, lat);
    const type = text(l, "type", lat);
    const page = exportedLoginPage(type, text(l, "path", lat), this.legacy);
    if (page !== undefined) return page;
    // A type this version does not know is a newer file's; a known type with a bad path is still refused.
    if (!this.tolerant || knownLoginType(type, this.legacy)) {
      throw new ImportRefused(`${at}login_page is not one the plugin writes`);
    }
    this.note(`${at}login_page is not one this version knows, left out`);
    return undefined;
  }

  private previous(o: Obj, at: string): Previous | undefined {
    if (!present(o, "previous")) return undefined;
    const pat = `${at}previous: `;
    const p = o.get("previous");
    if (!(p instanceof Map))
      throw new ImportRefused(`${at}previous is not an object`);
    this.known(p, PREVIOUS, pat);
    const stealer = intCount(p, "stealer", pat);
    const work = intCount(p, "work_accounts", pat);
    const personal = intCount(p, "personal_accounts", pat);
    const db = count(p, "db_records", pat, Number.MAX_SAFE_INTEGER);
    const checkedAt = this.time(p, "checked_at", pat);
    return previous(
      stealer,
      work,
      personal,
      db,
      checkedAt,
      flag(p, "db_whole_domain", pat),
    );
  }

  /** Refuses the first field not in `allowed`; a tolerant read skips it and says so. */
  private known(o: Obj, allowed: ReadonlySet<string>, at: string): void {
    for (const key of o.keys()) {
      if (!allowed.has(key)) {
        if (!this.tolerant) {
          throw new ImportRefused(`${at}unknown field ${quote(key)}`);
        }
        this.note(`${at}unknown field ${quote(key)}`);
      }
    }
  }

  /** The server's priority of a subdomain, 0 to 3, or undefined when the file has none. */
  private priority(o: Obj, at: string): number | undefined {
    if (!present(o, "priority")) return undefined;
    try {
      return count(o, "priority", at, MAX_PRIORITY);
    } catch (e) {
      // A newer file may score hosts differently: that field is skipped, the row is kept.
      if (!this.tolerant || !(e instanceof ImportRefused)) throw e;
      this.note(`${e.message}, left out`);
      return undefined;
    }
  }

  /** An ISO time no later than a few minutes past now, or undefined when absent. */
  private time(o: Obj, name: string, at: string): number | undefined {
    const s = text(o, name, at);
    if (s === undefined) return undefined;
    const t = parseInstant(s);
    if (t === undefined) throw new ImportRefused(`${at}${name} is not a time`);
    if (t > this.nowMs + CLOCK_SLACK_MS) {
      throw new ImportRefused(`${at}${name} is in the future`);
    }
    return t;
  }
}

/**
 * The rows of an export (Burp 0.1.0, 0.2.0 or 0.3.0, or this plugin's own), in file order; `nowMs` bounds check times. Refuses
 * with ImportRefused, a message for the user, when the file is not one.
 */
export function importJson(
  json: string | undefined,
  nowMs: number,
  maxHosts: number = IMPORT_MAX_HOSTS,
): ImportResult {
  if (json !== undefined && json.length > IMPORT_MAX_CHARS) {
    throw new ImportRefused("the file is too large");
  }
  if (json === undefined || json.trim() === "") {
    throw new ImportRefused("the file is empty");
  }
  const parsed = parseStrict(json);
  if (parsed === undefined) throw new ImportRefused("the file is not JSON");
  const root = parsed.value;
  if (!(root instanceof Map) || root.get("tool") !== "Hirdman Radar") {
    throw new ImportRefused("the file is not a Hirdman Radar JSON export");
  }
  const schema = schemaOf(root);
  return new Import(nowMs, schema > EXPORT_SCHEMA, schema === 0).read(
    root,
    maxHosts,
  );
}
