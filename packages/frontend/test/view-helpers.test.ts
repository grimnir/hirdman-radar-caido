import { hostResult, rowView, type RowView } from "core";
import { describe, expect, it } from "vitest";

import { segments } from "../src/components/login-view";
import { fitWidth, NameColumn } from "../src/components/name-column";
import {
  cellTitle,
  shownCell,
  type SortKey,
  sortRows,
} from "../src/components/results-view";

const NOW = Date.parse("2026-11-30T12:00:00Z");

function view(
  host: string,
  over: Partial<Parameters<typeof hostResult>[0]> = {},
): RowView {
  return rowView(
    hostResult({ host, domain: "example.com", status: "CHECKED", ...over }),
    {},
    NOW,
    false,
  );
}

const hostsOf = (rows: readonly RowView[]): string[] => rows.map((v) => v.host);
const by = (
  column: SortKey["column"],
  order: SortKey["order"] = 1,
): SortKey => ({
  column,
  order,
});

describe("sortRows, ResultsTableTest", () => {
  it("countsSortAsNumbersWithBlanksFirst", () => {
    const rows = [
      view("a.example.com", { stealer: 10 }),
      view("b.example.com", { stealer: 9 }),
      view("c.example.com", { stealer: 100 }),
      // Not checked: no count, and a blank sorts below zero.
      view("d.example.com", { status: "FOUND" }),
    ];
    expect(hostsOf(sortRows(rows, by("Infostealer")))).toEqual([
      "d.example.com",
      "b.example.com",
      "a.example.com",
      "c.example.com",
    ]);
    expect(hostsOf(sortRows(rows, by("Infostealer", -1)))[0]).toBe(
      "c.example.com",
    );
  });

  it("triageSortsInTheOrderOfTheWorkflowNotByLetters", () => {
    const rows = [
      view("a.example.com", {
        triage: { status: "REPORTED", note: "" },
      }),
      view("b.example.com", { triage: { status: "DONE", note: "" } }),
      view("c.example.com"),
    ];
    expect(hostsOf(sortRows(rows, by("Triage")))).toEqual([
      "c.example.com",
      "b.example.com",
      "a.example.com",
    ]);
  });

  it("stringColumnsCompareByCodePointNotByCollator", () => {
    // A collator puts "a" before "B"; code point order puts the capital first.
    const rows = [view("a.example.com"), view("B.example.com")];
    expect(hostsOf(sortRows(rows, by("Host")))).toEqual([
      "B.example.com",
      "a.example.com",
    ]);
  });

  it("riskSortsByTheSeverityOrderAndEqualKeysKeepTheirOrder", () => {
    const rows = [
      view("a.example.com"),
      view("b.example.com"),
      view("c.example.com"),
    ];
    expect(hostsOf(sortRows(rows, by("Risk")))).toEqual(hostsOf(rows));
    expect(hostsOf(sortRows(rows, by("Risk", -1)))).toEqual(hostsOf(rows));
  });
});

describe("shownCell, ResultsTableTest", () => {
  it("countsAreRightAlignedWithThousandsSeparators", () => {
    expect(shownCell("Infostealer", "10016")).toBe("10,016");
    expect(shownCell("Work", "1234")).toBe("1,234");
    expect(shownCell("Host logins", "0")).toBe("0");
    expect(shownCell("DB", "43778")).toBe("43,778");
    // A blank count stays blank, and text columns are not formatted.
    expect(shownCell("DB", "")).toBe("");
    expect(shownCell("Host", "10016")).toBe("10016");
    // The copies and exports keep plain numbers: the cell text is what the row view holds.
    expect(view("a.example.com", { stealer: 10016 }).cells.Infostealer).toBe(
      "10016",
    );
  });
});

describe("NameColumn", () => {
  const measure = (t: string): number => t.length * 8;
  const input = (names: string[], visible: number) => ({
    names,
    measure,
    header: measure("Host"),
    padding: 16,
    visible,
  });

  it("hostIsAsWideAsTheLongestName", () => {
    const longest = "very-long-internal-service-name.dev.example.com";
    const w = fitWidth(input(["a.example.com", longest], 1280));
    expect(w).toBe(measure(longest) + 16 + 24);
  });

  it("anExtremeNameIsCappedAtHalfTheTable", () => {
    const w = fitWidth(input(["x".repeat(400) + ".example.com"], 1000));
    expect(w).toBeLessThanOrEqual(500);
  });

  it("aColumnIsNeverNarrowerThanItsHeader", () => {
    const w = fitWidth(input([], 1000));
    expect(w).toBeGreaterThanOrEqual(measure("Host") + 16 + 24);
    // Even a narrow table gives the header its room.
    expect(fitWidth(input(["a.example.com"], 40))).toBeGreaterThanOrEqual(
      measure("Host") + 16 + 24,
    );
  });

  it("aDragSurvivesRowUpdatesAndEndsWithTheDomain", () => {
    const col = new NameColumn();
    const fitted = col.refit(input(["a.example.com"], 1280));
    col.drag();
    // The user's width stays while rows come and go.
    expect(col.refit(input(["a.example.com", "b.example.com"], 1280))).toBe(
      fitted,
    );
    // Another domain: the drag is forgotten and the fit applies again.
    col.reset();
    expect(col.refit(input(["x.example.org"], 1280))).toBeLessThan(
      fitted + 200,
    );
    expect(col.width).toBe(col.refit(input(["x.example.org"], 1280)));
  });
});

describe("segments", () => {
  it("marks every match whatever its case and leaves the rest as it was", () => {
    expect(segments("a Password and PASSWORD", "password")).toEqual([
      { text: "a ", hit: false },
      { text: "Password", hit: true },
      { text: " and ", hit: false },
      { text: "PASSWORD", hit: true },
    ]);
    expect(segments("no match", "password")).toEqual([
      { text: "no match", hit: false },
    ]);
    expect(segments("text", "")).toEqual([{ text: "text", hit: false }]);
    expect(segments("", "x")).toEqual([]);
  });

  it("marks at most 500 matches", () => {
    const parts = segments("password ".repeat(600), "password");
    expect(parts.filter((p) => p.hit)).toHaveLength(500);
    expect(parts.map((p) => p.text).join("")).toBe("password ".repeat(600));
  });

  it("markup in a text stays a text", () => {
    expect(segments("<img src=x> password", "password")[0]).toEqual({
      text: "<img src=x> ",
      hit: false,
    });
  });
});

describe("cellTitle", () => {
  it("shows the cell text when the cell has no tip", () => {
    expect(cellTitle("Host", undefined, "a.example.com")).toBe("a.example.com");
    expect(cellTitle("Host", "", "a.example.com")).toBe("a.example.com");
    expect(cellTitle("Host", undefined, "")).toBeUndefined();
  });

  it("keeps the tip and adds the cut text after it", () => {
    expect(cellTitle("Change", "Before: 10", "Infostealer +3, Work +5")).toBe(
      "Before: 10\nInfostealer +3, Work +5",
    );
    expect(cellTitle("Status", "Checked 2026-11-18", "")).toBe(
      "Checked 2026-11-18",
    );
    expect(cellTitle("Risk", "High", "High")).toBe("High");
  });

  it("leaves the columns that are not cut as they were", () => {
    expect(cellTitle("DB", undefined, "12345")).toBeUndefined();
    expect(cellTitle("Triage", "Note: x", "Done")).toBe("Note: x");
  });
});
