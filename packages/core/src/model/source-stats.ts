import type { HostResult } from "./host-result";

export const TOP = 10;
const CAVEAT = "One record may count for several hosts.";

/** One source: how many hosts name it and the sum of the records those hosts count. */
export interface Top {
  readonly name: string;
  readonly date: string | undefined;
  readonly hosts: number;
  readonly records: number;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** The sources most hosts name, then those with the most records; a source is a name with its date. */
export function topSources(
  rows: readonly HostResult[],
  limit: number = TOP,
): Top[] {
  const by = new Map<string, { top: Top }>();
  for (const r of rows) {
    for (const s of r.sources) {
      const name = s.name ?? "";
      const key = JSON.stringify([name, s.date ?? null]);
      const prev = by.get(key)?.top;
      by.set(key, {
        top: {
          name,
          date: s.date,
          hosts: (prev?.hosts ?? 0) + 1,
          records: (prev?.records ?? 0) + Math.max(0, s.count),
        },
      });
    }
  }
  return [...by.values()]
    .map((e) => e.top)
    .sort(
      (a, b) =>
        b.hosts - a.hosts ||
        b.records - a.records ||
        compareText(a.name, b.name) ||
        compareText(a.date ?? "", b.date ?? ""),
    )
    .slice(0, limit);
}

function part(t: Top, text: (s: string) => string): string {
  const date = t.date === undefined ? "" : ` (${text(t.date)})`;
  const hosts = t.hosts === 1 ? " host, " : " hosts, ";
  const records = t.records === 1 ? " record" : " records";
  return `${text(t.name)}${date}: ${t.hosts}${hosts}${t.records}${records}`;
}

/**
 * "Top sources: Stealer Logs (2024-03): 2 hosts, 17 records; ... One record may count for several hosts."; "" for none.
 * Each source name and date goes through `text`, as for a Markdown report.
 */
export function sourcesLine(
  top: readonly Top[],
  text: (s: string) => string = (s) => s,
): string {
  if (top.length === 0) return "";
  return `Top sources: ${top.map((t) => part(t, text)).join("; ")}. ${CAVEAT}`;
}
