import type { ColumnId, Risk, RowView, ShowFilter } from "core";
import { freshBreach } from "core";
import type { CSSProperties } from "vue";

import { css, isDark, readable, type Rgb, riskText, wash } from "./risk-colors";

/** Fixed height of a row in px: the virtual scroller needs it, and the cells keep to one line. */
export const ROW_HEIGHT = 28;

/** Columns that hold counts: right aligned, with thousands separators. */
export const COUNT_COLUMNS: ReadonlySet<ColumnId> = new Set([
  "Infostealer",
  "Work",
  "Host logins",
  "DB",
  "Findings",
]);

/** The widest usual value of each column, in characters; Host is measured on its rows (Burp's SAMPLES). */
export const SAMPLES: Readonly<Record<ColumnId, string>> = {
  Start: "P1",
  Host: "",
  Type: "Business systems",
  Risk: "Medium",
  Scope: "out",
  Infostealer: "000,000",
  Work: "000,000",
  "Host logins": "000,000",
  DB: "0,000,000",
  Change: "Infostealer +000",
  "Latest breach": "2024-03-21",
  "Login page": "FortiGate SSL VPN",
  Findings: "000",
  Traffic: "no",
  Triage: "In progress",
  Status: "Checked (nothing found)",
};

/** "10,016", as in the issue text; blank stays blank. */
export function shownCell(c: ColumnId, text: string): string {
  if (!COUNT_COLUMNS.has(c) || text === "") return text;
  return Number(text).toLocaleString("en-US");
}

/** The columns whose text a fixed layout can cut; the others are as wide as their widest usual value. */
const CUT_COLUMNS: ReadonlySet<ColumnId> = new Set([
  "Host",
  "Type",
  "Change",
  "Login page",
  "Status",
]);

/**
 * The tooltip of a cell. A column that can be cut shows the cell text in it (after its own tip, if it has one);
 * the other columns keep their tip, or none.
 */
export function cellTitle(
  c: ColumnId,
  tip: string | undefined,
  text: string,
): string | undefined {
  const own = tip === "" ? undefined : tip;
  if (!CUT_COLUMNS.has(c) || text === "" || text === own) return own;
  return own === undefined ? text : `${own}\n${text}`;
}

type SortOrder = 1 | -1;

export interface SortKey {
  readonly column: ColumnId;
  readonly order: SortOrder;
}

/**
 * The rows sorted by the column's sort key: numbers as numbers (a blank count is below zero), text by code point as
 * Java compares it, not with a collator. The sort is stable, so equal keys keep the start here order.
 */
export function sortRows(rows: readonly RowView[], key: SortKey): RowView[] {
  const { column, order } = key;
  return [...rows].sort((a, b) => {
    const x = a.sort[column];
    const y = b.sort[column];
    const c =
      typeof x === "number" && typeof y === "number"
        ? x - y
        : x < y
          ? -1
          : x > y
            ? 1
            : 0;
    return c * order;
  });
}

/** The wash of a fresh breach over a background that is not known: the Medium colour at the wash's strength. */
const UNKNOWN_WASH = "rgba(245, 158, 11, 0.18)";

/** How a cell is drawn: its text colour, and a background wash when the cell has one. */
type CellLook = Pick<CSSProperties, "color" | "background">;

function colorRisk(v: RowView, c: ColumnId): Risk {
  switch (c) {
    case "Risk":
      return v.risk;
    case "Infostealer":
    case "Work":
      return Number(v.sort[c]) > 0 ? "HIGH" : "NONE";
    case "Host logins":
      return Number(v.sort[c]) > 0 ? "MEDIUM" : "NONE";
    default:
      return "NONE";
  }
}

/**
 * Colour marks only the Risk word and non-zero Infostealer, Work (High) and Host logins (Medium); zero stays neutral. A
 * latest breach within the period the Show filter chose gets a soft background, and the text colour is picked against
 * the cell's own background. A risk colour that does not read on the background gives way to the theme's text colour.
 * `background` is the table's background colour; undefined while it is not known.
 */
export function cellLook(
  v: RowView,
  c: ColumnId,
  show: ShowFilter,
  background: Rgb | undefined,
  inherited?: Rgb,
): CellLook {
  const fresh = c === "Latest breach" && freshBreach(v, show);
  const bg =
    fresh && background !== undefined ? wash(background, "MEDIUM") : background;
  let text = readable(riskText(colorRisk(v, c), isDark(bg)), undefined, bg);
  // A washed cell without a risk colour takes the theme's text colour, which can be a muted grey that does not read
  // on the wash: then, or when that colour is not known, the text is near-black or near-white.
  if (text === undefined && fresh && bg !== undefined) {
    if (readable(inherited, undefined, bg) === undefined)
      text = isDark(bg) ? NEAR_WHITE : NEAR_BLACK;
  }
  return {
    ...(text === undefined ? {} : { color: css(text) }),
    ...(fresh ? { background: bg === undefined ? UNKNOWN_WASH : css(bg) } : {}),
  };
}

const NEAR_BLACK: Rgb = { r: 34, g: 34, b: 34 };
const NEAR_WHITE: Rgb = { r: 238, g: 238, b: 238 };

/** The table's background while it cannot be read: Caido's dark theme, which is its default. */
export const FALLBACK_BACKGROUND: Rgb = { r: 33, g: 33, b: 36 };
