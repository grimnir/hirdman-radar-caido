import type { BreachSource, Finding } from "../api/events";
import { oneLine } from "../api/text";
import { htmlText } from "../issues/finding-text";
import { type HostResult, review } from "../model/host-result";
import { compareRisk, riskLabel, riskOfSeverity } from "../model/risk";
import { triageStatusLabel } from "../model/triage";

import { previousText } from "./columns";
import { hostLines } from "./host-view";

export const DETAILS_NONE = "Select a host to see its details.";
export const DETAILS_TAB = "Details";
export const LOGIN_TAB = "Login page";

// The characters `htmlText` escapes with a backslash; its text is Markdown, and this pane shows plain text.
const ESCAPED = /\\([\\`*_~|[\]@(:.#+\-=)])/g;

/**
 * The server's HTML as plain text for a text area: the lists and paragraphs of `htmlText`, with its Markdown and entity
 * escapes taken off again. Whatever was markup stays the text it was, so the result is only ever shown as text.
 */
function plain(html: string | undefined): string {
  return htmlText(html)
    .replace(ESCAPED, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function sourceTable(sources: readonly BreachSource[]): string {
  const name = (s: BreachSource): string => oneLine(s.name ?? "");
  const width = Math.max(...sources.map((s) => name(s).length));
  const row = (n: string, records: string, date: string): string =>
    `${n.padEnd(width)}  ${records.padStart(8)}  ${date}`;
  return [
    row("Source", "Records", "Date"),
    ...sources.map((s) => row(name(s), String(s.count), s.date ?? "no date")),
  ].join("\n");
}

/** Each finding with a detail or a remediation, most severe first. */
function findings(r: HostResult): string[] {
  const rank = (f: Finding) => riskOfSeverity(f.severity);
  const out: string[] = [];
  for (const f of [...r.findings].sort((a, b) =>
    compareRisk(rank(b), rank(a)),
  )) {
    const detail = plain(f.detail);
    const fix = plain(f.remediation);
    if (detail === "" && fix === "") continue;
    const risk = rank(f);
    const lines = [
      `${risk === "NONE" ? "" : `${riskLabel(risk)}: `}${oneLine(f.name ?? "")}`,
    ];
    if (detail !== "") lines.push(`Detail: ${detail}`);
    if (fix !== "") lines.push(`Remediation: ${fix}`);
    out.push(lines.join("\n"));
  }
  return out;
}

/**
 * Everything the plugin knows about one host as plain text for the details panel: the editor's lines, the breach sources
 * with their dates, the previous check, the server's detail and remediation, the triage note and the review line. Server
 * text is made plain by `plain` and is only ever put in a text area, never rendered. `nowMs` dates a saved result the
 * server gave instead of a new check.
 */
export function detailsText(r: HostResult, nowMs: number): string {
  let b = hostLines(r, nowMs).join("\n");
  if (r.sources.length > 0)
    b += `\n\nBreach sources\n${sourceTable(r.sources)}`;
  const previous = previousText(r);
  if (previous !== undefined) b += `\n\n${previous}`;
  const f = findings(r);
  if (f.length > 0) b += `\n\nServer findings\n${f.join("\n\n")}`;
  b += `\n\nTriage: ${triageStatusLabel(r.triage.status)}`;
  if (r.triage.note !== "") b += `\nNote: ${r.triage.note}`;
  const rev = review(r);
  if (rev !== undefined) b += `\n\nReview: ${rev}`;
  return b;
}

/** What the details pane shows for a selection, and what the frontend must do with it. */
export interface DetailsShown {
  /** The text differs from what was shown before. */
  readonly changed: boolean;
  /** Another host: the caret goes back to the top. */
  readonly resetCaret: boolean;
}

/** The text of the panel under the results table: one host shows its details, anything else says what to do. */
export class DetailsModel {
  text = DETAILS_NONE;
  private host = "";
  /** The time the shown text was written for. */
  private shownAt = 0;

  show(rows: readonly HostResult[], nowMs: number): DetailsShown {
    const row = rows.length === 1 ? rows[0] : undefined;
    if (row === undefined) {
      this.host = "";
      return this.set(
        rows.length === 0
          ? DETAILS_NONE
          : `${rows.length} hosts selected. Select one host to see its details.`,
        false,
      );
    }
    const same = row.host === this.host;
    // "Checked 5 min ago" changes with the clock alone: a row that did not change keeps its text and the selection in it.
    if (same && detailsText(row, this.shownAt) === this.text) {
      return { changed: false, resetCaret: false };
    }
    this.host = row.host;
    this.shownAt = nowMs;
    return this.set(detailsText(row, nowMs), !same);
  }

  private set(shown: string, resetCaret: boolean): DetailsShown {
    const changed = shown !== this.text;
    this.text = shown;
    return { changed, resetCaret };
  }
}
