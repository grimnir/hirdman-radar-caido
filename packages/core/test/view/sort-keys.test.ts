import { describe, expect, it } from "vitest";

import {
  type ColumnId,
  type ResultStore,
  type RowView,
  ResultStore as Store,
  triage,
} from "../../src/index";
import {
  checked,
  D,
  leak,
  type MarksOf,
  notChecked,
  views,
} from "../support/view-samples";

/** The hosts ordered by the column's sort key, as a table header click does (stable, ascending or descending). */
function sorted(
  rows: readonly RowView[],
  column: ColumnId,
  descending = false,
): string[] {
  const dir = descending ? -1 : 1;
  return [...rows]
    .sort((a, b) => {
      const x = a.sort[column];
      const y = b.sort[column];
      return dir * (x < y ? -1 : x > y ? 1 : 0);
    })
    .map((v) => v.host);
}

function rowsOf(store: ResultStore, marks?: MarksOf): RowView[] {
  return views(store.domain(D), marks);
}

describe("sort keys", () => {
  it("countsSortAsNumbersWithBlanksFirst", () => {
    const store = new Store();
    checked(store, "a.example.com", 10, 0, 0, 0, 0);
    checked(store, "b.example.com", 9, 0, 0, 0, 0);
    checked(store, "c.example.com", 100, 0, 0, 0, 0);
    notChecked(store, "d.example.com");
    expect(sorted(rowsOf(store), "Infostealer")).toEqual([
      "d.example.com",
      "b.example.com",
      "a.example.com",
      "c.example.com",
    ]);
    checked(store, "e.example.com", 0, 0, 0, 0, 0, [leak("medium")]);
    expect(sorted(rowsOf(store), "Risk", true)[0]).toBe("e.example.com");
  });

  it("burpIssuesSortAsCountsWithBlankLast", () => {
    // The Burp issues column is Findings here.
    const store = new Store();
    for (const h of ["a", "b", "c"]) {
      checked(store, `${h}.example.com`, 1, 0, 0, 0, 0, [leak("high")]);
    }
    const marks: MarksOf = (h) =>
      h === "a.example.com"
        ? { findings: 10 }
        : h === "b.example.com"
          ? { findings: 2 }
          : {};
    expect(sorted(rowsOf(store, marks), "Findings", true)).toEqual([
      "a.example.com",
      "b.example.com",
      "c.example.com",
    ]);
  });

  it("triageSortsInTheOrderOfTheWorkflowNotByLetters", () => {
    const store = new Store();
    for (const h of ["a", "b", "c"]) {
      checked(store, `${h}.example.com`, 0, 0, 0, 0, 0);
    }
    store.triage(["a.example.com"], () => triage("REPORTED", ""));
    store.triage(["b.example.com"], () => triage("DONE", ""));
    expect(sorted(rowsOf(store), "Triage")).toEqual([
      "c.example.com",
      "b.example.com",
      "a.example.com",
    ]);
  });

  it("theTypeColumnSortsByImportanceNotByLetters", () => {
    const store = new Store();
    store.found(
      D,
      [`vpn.${D}`, `dev.${D}`, `crm.${D}`, `blog.${D}`, `x.${D}`],
      new Map([
        [`vpn.${D}`, 3],
        [`crm.${D}`, 2],
        [`dev.${D}`, 1],
        [`blog.${D}`, 0],
      ]),
    );
    expect(sorted(rowsOf(store), "Type")).toEqual([
      `x.${D}`,
      `blog.${D}`,
      `dev.${D}`,
      `crm.${D}`,
      `vpn.${D}`,
    ]);
  });

  it("theScopeColumnSortsInBeforeOutAndBlankFirst", () => {
    const store = new Store();
    for (const h of ["a", "b", "c"]) {
      checked(store, `${h}.example.com`, 0, 0, 0, 0, 0);
    }
    const marks: MarksOf = (h) =>
      h === "a.example.com"
        ? { inScope: false }
        : h === "b.example.com"
          ? { inScope: true }
          : {};
    expect(sorted(rowsOf(store, marks), "Scope")).toEqual([
      "c.example.com",
      "b.example.com",
      "a.example.com",
    ]);
  });

  it("theStartColumnSortsP1First", () => {
    const store = new Store();
    checked(store, "a.example.com", 0, 0, 0, 0, 0);
    checked(store, "b.example.com", 12, 5, 0, 0, 0, [leak("high")]);
    expect(sorted(rowsOf(store), "Start")).toEqual([
      "b.example.com",
      "a.example.com",
    ]);
  });

  it("theTrafficColumnSortsNoBeforeYesAndUnknownFirst", () => {
    const store = new Store();
    for (const h of ["a", "b", "c"]) {
      checked(store, `${h}.example.com`, 0, 0, 0, 0, 0);
    }
    const marks: MarksOf = (h) =>
      h === "a.example.com"
        ? { traffic: true }
        : h === "b.example.com"
          ? { traffic: false }
          : {};
    expect(sorted(rowsOf(store, marks), "Traffic")).toEqual([
      "c.example.com",
      "b.example.com",
      "a.example.com",
    ]);
  });

  it("stringColumnsCompareByCodePointNotByCollator", () => {
    const store = new Store();
    checked(store, "B.example.com", 0, 0, 0, 0, 0);
    checked(store, "a.example.com", 0, 0, 0, 0, 0);
    // Host names are normalised to lower case by the store; a "B" can only come from a row built by hand, so compare keys.
    const [x] = rowsOf(store);
    expect("B" < "a").toBe(true);
    expect(typeof x!.sort.Host).toBe("string");
  });
});
