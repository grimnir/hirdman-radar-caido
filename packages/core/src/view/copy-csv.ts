import { csvCell } from "../export/export";

import type { ColumnId, RowView } from "./columns";

/** The columns of the copied CSV: those of earlier versions, without the ones that are worked out here or come from Caido. */
const COPIED: readonly [ColumnId, string][] = [
  ["Host", "Host"],
  ["Risk", "Risk"],
  ["Scope", "Scope"],
  ["Type", "Type"],
  ["Infostealer", "Infostealer"],
  ["Work", "Work"],
  ["Host logins", "Host logins"],
  ["DB", "DB records"],
  ["Change", "Change"],
  ["Latest breach", "Latest breach"],
  ["Login page", "Login page"],
  ["Status", "Status"],
];

/** CSV of the given rows, column names first, quoted and defused as the CSV export does. */
export function copyCsv(rows: readonly RowView[]): string {
  let b = `${COPIED.map(([, name]) => name).join(",")}\n`;
  for (const v of rows) {
    b += `${COPIED.map(([id]) => csvCell(v.cells[id])).join(",")}\n`;
  }
  return b;
}
