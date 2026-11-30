import { count } from "../jobs/status-text";
import { type HostResult, hostRisk } from "../model/host-result";
import { type Risk, riskLabel } from "../model/risk";

// not ported: ProxyResponseHandler, Annotations objects, ProxyHistoryFilter, CachedFlag, the shared timer and the Burp thread (the adapter writes the notes and colours)

/** The start of every note the plugin writes, and what tells it a note is already there. */
export const HIGHLIGHT_NOTE = "Hirdman Radar: ";

/**
 * Burp's RED and ORANGE highlight colours as Caido's HTTP History keeps them: the exact strings its own row menu
 * (Highlight > Red, Highlight > Orange) writes through updateRequestMetadata. Read from the menu's code in the caido-cli
 * that ships with the Caido 0.60 app (it reports 0.59.0), then written and read back there. Caido's stylesheet maps them
 * to #bb3829 and #a84f08; the menu's "No color" writes "transparent". The menu's own strings keep the plugin's red the
 * same red as the user's.
 */
export const HIGHLIGHT_HIGH = "var(--c-highlight-color-red)";
export const HIGHLIGHT_MEDIUM = "var(--c-highlight-color-orange)";

/** What a request without a colour holds: nothing, or what Caido's "No color" writes. */
const NO_COLOR = new Set(["", "none", "transparent"]);

/**
 * Whether the item has a colour of its own, one the plugin must not touch: any colour but none. Burp's
 * hasHighlightColor is a colour that is not NONE; Caido has none as null (which the adapter reads as ""), and
 * "transparent" after "No color".
 */
export function hasHighlightColor(color: string | undefined): boolean {
  return color !== undefined && !NO_COLOR.has(color.trim().toLowerCase());
}

function marked(risk: Risk): boolean {
  return risk === "HIGH" || risk === "MEDIUM";
}

function colorOf(risk: Risk): string {
  return risk === "HIGH" ? HIGHLIGHT_HIGH : HIGHLIGHT_MEDIUM;
}

/**
 * The colour a row asks for on its HTTP History items: red for High, orange for Medium. Undefined leaves the item alone:
 * no row, any other risk, or a colour the user already set.
 */
export function highlightColor(
  row: HostResult | undefined,
  currentColor: string | undefined,
): string | undefined {
  if (row === undefined) return undefined;
  const risk = hostRisk(row);
  return marked(risk) && !hasHighlightColor(currentColor)
    ? colorOf(risk)
    : undefined;
}

/** The host's non-zero counts in the words of the table's columns, shared by every note the plugin writes. */
export function highlightCounts(r: HostResult): string[] {
  const parts: string[] = [];
  if (r.stealer > 0) parts.push(count(r.stealer, "infostealer record"));
  if (r.work > 0) parts.push(count(r.work, "work email record"));
  if (r.personal > 0) parts.push(count(r.personal, "host login record"));
  return parts;
}

/** "Hirdman Radar: High risk, 12 infostealer records, 3 work email records": counts that are zero are left out. */
export function highlightNote(r: HostResult): string {
  return `${HIGHLIGHT_NOTE}${[`${riskLabel(hostRisk(r))} risk`, ...highlightCounts(r)].join(", ")}`;
}

/** What a host's row adds to an item: the notes to write, and the colour, undefined where the user's own colour stays. */
export interface HighlightMark {
  readonly notes: string;
  readonly color: string | undefined;
}

/** The notes and colour the row asks for, or undefined when the item needs nothing: low risk, unknown host, note already there. */
export function highlightMark(
  row: HostResult | undefined,
  notes: string | undefined,
  currentColor: string | undefined,
): HighlightMark | undefined {
  if (row === undefined || !marked(hostRisk(row))) return undefined;
  if (notes?.includes(HIGHLIGHT_NOTE) === true) return undefined;
  const note = highlightNote(row);
  return {
    notes:
      notes === undefined || notes.trim() === "" ? note : `${notes}; ${note}`,
    color: highlightColor(row, currentColor),
  };
}

/**
 * The hosts whose HTTP History items still wait for a mark: a host is queued when its check gave High or Medium while the
 * setting was on, and every 30 s the batch may be walked once. A walk that took longer than 300 ms (a large history) makes
 * the next one wait 5 minutes. Nothing is sent anywhere.
 */
export class HistoryMarks {
  static readonly PERIOD_MS = 30_000;
  /** A walk longer than SLOW_WALK_MS means a large history: the next one waits this long. */
  static readonly SLOW_PERIOD_MS = 5 * 60_000;
  static readonly SLOW_WALK_MS = 300;

  private readonly pending = new Set<string>();
  private closed = false;
  /** No walk starts before this time. */
  private notBefore = 0;
  /** Whether a walk was ever made; the clock may be negative, so zero is no start value. */
  private didWalk = false;

  /** A checked row: its host waits for the next walk when the setting is on and the risk is High or Medium. */
  offer(row: HostResult, enabled: boolean): void {
    if (marked(hostRisk(row)) && enabled && !this.closed) {
      this.pending.add(row.host.toLowerCase());
    }
  }

  /**
   * One tick: the lower-case hosts to walk the history for, or undefined when no walk is due. A batch is taken once; one
   * taken while the setting is off is dropped, as the user wanted no marks.
   */
  next(nowMs: number, enabled: boolean): ReadonlySet<string> | undefined {
    if (this.closed || this.pending.size === 0) return undefined;
    if (this.didWalk && nowMs < this.notBefore) return undefined;
    const hosts = new Set(this.pending);
    this.pending.clear();
    return enabled ? hosts : undefined;
  }

  /** A walk that started at `startMs` took `tookMs`. */
  walked(startMs: number, tookMs: number): void {
    // A second under the period, so the tick that comes one period after this walk's start is not turned away.
    const period =
      tookMs > HistoryMarks.SLOW_WALK_MS
        ? HistoryMarks.SLOW_PERIOD_MS
        : HistoryMarks.PERIOD_MS;
    this.notBefore = startMs + period - 1000;
    this.didWalk = true;
  }

  /** Unload: the waiting hosts are dropped and nothing is collected any more. */
  close(): void {
    this.closed = true;
    this.pending.clear();
  }
}
