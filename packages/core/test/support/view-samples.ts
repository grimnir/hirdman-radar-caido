import {
  type BreachSource,
  breachSource,
  check,
  filterRows,
  type Finding,
  type HostResult,
  finding as makeFinding,
  parseQuery,
  type ResultStore,
  type RowMarks,
  type RowQuery,
  type RowView,
  rowView,
  type ShowFilter,
  startHereOrder,
} from "../../src/index";

export const D = "example.com";
export const NOW = Date.parse("2026-11-28T10:00:00Z");

export function leak(severity: string): Finding {
  return makeFinding({
    kind: "stealer",
    severity,
    confidence: "tentative",
    name: `Leak ${severity}`,
    detail: "",
    background: "",
    remediation: "",
  });
}

export function sources(
  ...dates: (string | undefined)[]
): readonly BreachSource[] {
  return dates.map((d) => breachSource("S", d, 1));
}

/** A successful host check, as Burp's tests wrote it: work, personal, email and url counts, then the stealer count. */
export function checked(
  store: ResultStore,
  host: string,
  stealer: number,
  work: number,
  personal: number,
  email: number,
  url: number,
  findings: readonly Finding[] = [],
  breachSources: readonly BreachSource[] = [],
  atMs = 0,
): HostResult {
  return store.apply(
    D,
    check({
      root: false,
      domain: host,
      hcCorpFound: work,
      hcOriginFound: personal,
      dbEmailCount: email,
      dbUrlCount: url,
      stealerCount: stealer,
      hcChecked: true,
      findings,
      breachSources,
    }),
    atMs,
  )!;
}

export function notChecked(
  store: ResultStore,
  host: string,
  atMs = 0,
): HostResult {
  return store.apply(
    D,
    check({ root: false, domain: host, hcChecked: false }),
    atMs,
  )!;
}

export type MarksOf = (host: string) => RowMarks;

const NO_MARKS: MarksOf = () => ({});

export function views(
  rows: readonly HostResult[],
  marks: MarksOf = NO_MARKS,
  nowMs = NOW,
  scopeSet = true,
): RowView[] {
  return rows.map((r) => rowView(r, marks(r.host), nowMs, scopeSet));
}

/** The rows of the domain as the table shows them: filtered and searched, then in start here order. */
export function shown(
  store: ResultStore,
  show: ShowFilter = "ALL",
  query: RowQuery | string = "",
  options: { marks?: MarksOf; scopeSet?: boolean; nowMs?: number } = {},
): RowView[] {
  const q = typeof query === "string" ? parseQuery(query) : query;
  const scopeSet = options.scopeSet ?? false;
  const v = views(store.domain(D), options.marks, options.nowMs, scopeSet);
  return startHereOrder(filterRows(v, show, q, scopeSet), scopeSet);
}

export function hostsOf(rows: readonly RowView[]): string[] {
  return rows.map((r) => r.host);
}
