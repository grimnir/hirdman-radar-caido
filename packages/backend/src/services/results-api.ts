import {
  copyCsv,
  type CsvContext,
  DomainsOverview,
  exportCsv,
  exportFileName,
  exportJson,
  exportJsonLines,
  type HostResult,
  HOSTS_FILE,
  importJson,
  ImportRefused,
  LOGIN_PAGES_FILE,
  markdownSummary,
  normalize,
  reportBlock,
  type ResultStore,
  type RowMarks,
  rowView,
  StatusText,
  targetLists,
  URLS_FILE,
} from "core";
import type { CopyKind, ExportKind, ImportResult } from "shared";

/** What the exports and copies read besides the rows. */
export interface ResultsContext extends CsvContext {
  readonly version: string;
  /** The radar site for report links; undefined in a Private project. */
  readonly site: string | undefined;
  /** The row's marks, for the copied CSV. */
  marks(row: HostResult): RowMarks;
  /** Whether a scope is selected, so the copied CSV's scope cell says something. */
  readonly scopeSet: boolean;
}

/** The rows of the hosts that have one, in the order given. */
export function rowsOf(
  store: ResultStore,
  hosts: readonly string[],
): HostResult[] {
  const out: HostResult[] = [];
  const seen = new Set<string>();
  for (const h of hosts) {
    const r = store.host(h);
    if (r !== undefined && !seen.has(r.host)) {
      seen.add(r.host);
      out.push(r);
    }
  }
  return out;
}

/** The base URL Burp put in its site map and its copies. */
function baseUrl(host: string): string {
  return `https://${host}/`;
}

/** A file of the Export menu, port of Java ExportActions' writers: the text and the name to save it under. */
export function exportText(
  store: ResultStore,
  kind: ExportKind,
  hosts: readonly string[] | undefined,
  domain: string | undefined,
  ctx: ResultsContext,
): { name: string; text: string } {
  const d = domain === undefined ? undefined : (normalize(domain) ?? domain);
  const rows = hosts === undefined ? store.all() : rowsOf(store, hosts);
  switch (kind) {
    case "json":
      return {
        name: exportFileName(d, "json"),
        text: exportJson(rows, {
          ...ctx,
          domain: d,
          card: d === undefined ? undefined : store.card(d),
        }),
      };
    case "jsonl":
      return {
        name: exportFileName(d, "jsonl"),
        text: exportJsonLines(rows, ctx),
      };
    case "csv":
      return { name: exportFileName(d, "csv"), text: exportCsv(rows, ctx) };
    case "hosts":
      return { name: HOSTS_FILE, text: targetLists(rows).hosts };
    case "urls":
      return { name: URLS_FILE, text: targetLists(rows).urls };
    case "login-pages":
      return { name: LOGIN_PAGES_FILE, text: targetLists(rows).loginPages };
    case "summary": {
      // The whole domain whatever the rows shown; without a domain, every domain under one title.
      if (d !== undefined) {
        return {
          name: exportFileName(d, "md"),
          text: markdownSummary(
            d,
            store.domain(d),
            ctx.site,
            ctx.nowMs,
            store.history(d),
          ),
        };
      }
      const all = new DomainsOverview(store);
      all.refresh();
      return {
        name: exportFileName(undefined, "md"),
        text: all.summary(ctx.site, ctx.nowMs),
      };
    }
  }
}

/** A Copy item of the row menu, port of Java RadarTab's copies. */
export function copyText(
  rows: readonly HostResult[],
  kind: CopyKind,
  ctx: ResultsContext,
): string {
  switch (kind) {
    case "hosts":
      return rows.map((r) => r.host).join("\n");
    case "urls":
      return rows.map((r) => baseUrl(r.host)).join("\n");
    case "csv":
      return copyCsv(
        rows.map((r) => rowView(r, ctx.marks(r), ctx.nowMs, ctx.scopeSet)),
      );
    case "report":
      return reportBlock(rows, ctx.site);
  }
}

/** What a newer file had that this version skipped: the first few, then how many more. */
function skippedList(notes: readonly string[], skipped: number): string {
  const more = skipped - notes.length;
  return notes.join("; ") + (more > 0 ? `; and ${more} more` : "");
}

/**
 * Port of Java ExportActions.read: the file is checked whole before any row is added, then merged. The file's card
 * fills a domain that has rows and no card yet; a card from a scan here is newer than a file.
 */
export function importInto(
  store: ResultStore,
  text: string,
  nowMs: number,
  info: (line: string) => void,
  error: (line: string) => void,
): ImportResult {
  let read;
  try {
    read = importJson(text, nowMs);
  } catch (e) {
    if (!(e instanceof ImportRefused)) throw e;
    error(`Hirdman Radar: import refused: ${e.message}`);
    return { kind: "refused", reason: e.message };
  }
  const merged = store.merge(read.rows);
  const d = read.domain;
  if (
    d !== undefined &&
    read.card !== undefined &&
    store.card(d) === undefined &&
    store.domain(d).length > 0
  ) {
    store.setCard(d, read.card);
  }
  info(
    `Hirdman Radar: imported ${StatusText.count(read.rows.length, "host")}: ${merged.added} new, ${merged.updated} ` +
      `updated, ${merged.kept} kept${merged.full > 0 ? `, ${merged.full} left out` : ""}` +
      (read.skipped > 0
        ? `; skipped ${read.skipped}: ${skippedList(read.notes, read.skipped)}`
        : ""),
  );
  return {
    kind: "imported",
    hosts: read.rows.length,
    merged,
    skipped: read.skipped,
    notes: read.notes,
  };
}
