import { describe, expect, it } from "vitest";

import {
  hasHighlightColor,
  HIGHLIGHT_HIGH,
  HIGHLIGHT_MEDIUM,
  HIGHLIGHT_NOTE,
  highlightColor,
  highlightMark,
  HistoryMarks,
  type HostResult,
  ResultStore,
} from "../../src/index";
import { check, finding } from "../support/store-samples";

const T0 = Date.parse("2026-11-17T12:00:00Z");

function row(
  store: ResultStore,
  host: string,
  severity: string | undefined,
  stealer: number,
  work = 0,
  personal = 0,
): HostResult {
  const c = check(
    host,
    true,
    stealer,
    ...(severity === undefined ? [] : [finding("k", severity)]),
  );
  const r = store.apply(
    "example.com",
    { ...c, hcCorpFound: work, hcOriginFound: personal },
    T0,
  );
  if (r === undefined) throw new Error("no row");
  return r;
}

describe("highlightColor", () => {
  it("high risk is red and medium is orange", () => {
    const store = new ResultStore();
    expect(
      highlightColor(row(store, "vpn.example.com", "high", 12, 3), undefined),
    ).toBe(HIGHLIGHT_HIGH);
    expect(
      highlightColor(row(store, "mail.example.com", "medium", 0, 0, 1), "none"),
    ).toBe(HIGHLIGHT_MEDIUM);
  });

  it("low risk, clean and unknown hosts are left alone", () => {
    const store = new ResultStore();
    store.found("example.com", ["found.example.com"]);
    expect(
      highlightColor(row(store, "low.example.com", "low", 0), undefined),
    ).toBeUndefined();
    expect(
      highlightColor(row(store, "clean.example.com", undefined, 0), undefined),
    ).toBeUndefined();
    expect(
      highlightColor(store.host("found.example.com"), undefined),
    ).toBeUndefined();
    expect(highlightColor(undefined, undefined)).toBeUndefined();
  });

  it("the users own colour stays", () => {
    const store = new ResultStore();
    const r = row(store, "vpn.example.com", "high", 2);
    expect(highlightColor(r, "green")).toBeUndefined();
    expect(highlightColor(r, "")).toBe(HIGHLIGHT_HIGH);
    expect(highlightColor(r, "NONE")).toBe(HIGHLIGHT_HIGH);
    // Caido's "No color" item writes "transparent".
    expect(highlightColor(r, "transparent")).toBe(HIGHLIGHT_HIGH);
    expect(highlightColor(r, "var(--c-highlight-color-green)")).toBeUndefined();
  });

  it("the colours are the strings Caido's own Highlight menu writes", () => {
    // Read from the HTTP History row menu of Caido's caido-cli and written back there through updateRequestMetadata.
    expect(HIGHLIGHT_HIGH).toBe("var(--c-highlight-color-red)");
    expect(HIGHLIGHT_MEDIUM).toBe("var(--c-highlight-color-orange)");
  });

  it("no colour is null, empty, none or transparent; anything else is the users", () => {
    for (const none of [
      undefined,
      "",
      " ",
      "none",
      "NONE",
      "transparent",
      "Transparent",
    ]) {
      expect(hasHighlightColor(none)).toBe(false);
    }
    for (const mine of ["var(--c-highlight-color-blue)", "#bb3829", "red"]) {
      expect(hasHighlightColor(mine)).toBe(true);
    }
  });
});

describe("highlightMark", () => {
  it("high risk hosts are red with their counts", () => {
    const store = new ResultStore();
    const r = row(store, "vpn.example.com", "high", 12, 3);
    expect(highlightMark(r, "", undefined)).toEqual({
      notes:
        "Hirdman Radar: High risk, 12 infostealer records, 3 work email records",
      color: HIGHLIGHT_HIGH,
    });
  });

  it("medium risk hosts are orange", () => {
    const store = new ResultStore();
    const r = row(store, "mail.example.com", "medium", 0, 0, 1);
    expect(highlightMark(r, undefined, "none")).toEqual({
      notes: "Hirdman Radar: Medium risk, 1 host login record",
      color: HIGHLIGHT_MEDIUM,
    });
  });

  it("low risk, clean and unknown hosts are left alone", () => {
    const store = new ResultStore();
    expect(
      highlightMark(row(store, "low.example.com", "low", 0), "", undefined),
    ).toBeUndefined();
    expect(
      highlightMark(
        row(store, "clean.example.com", undefined, 0),
        "",
        undefined,
      ),
    ).toBeUndefined();
    expect(highlightMark(undefined, "", undefined)).toBeUndefined();
  });

  it("the users colour and notes are kept", () => {
    const store = new ResultStore();
    const r = row(store, "vpn.example.com", "high", 2);
    expect(highlightMark(r, "mine", "green")).toEqual({
      notes: "mine; Hirdman Radar: High risk, 2 infostealer records",
      color: undefined,
    });
  });

  it("a note is not added twice", () => {
    const store = new ResultStore();
    const r = row(store, "vpn.example.com", "high", 2);
    const once = highlightMark(r, undefined, undefined);
    expect(once?.notes.startsWith(HIGHLIGHT_NOTE)).toBe(true);
    expect(highlightMark(r, once?.notes, HIGHLIGHT_HIGH)).toBeUndefined();
  });

  // aResponseThatCannotBeReadPassesAndIsLoggedOnce and offLeavesEverythingAlone are ported with the Caido hook, in
  // backend/test/caido/traffic-hook.test.ts.
  // not ported: responsesToTheBrowserPassUnchanged (Montoya's handler return value; Caido's hook cannot change a response)
});

describe("HistoryMarks", () => {
  function setup() {
    const store = new ResultStore();
    const marks = new HistoryMarks();
    const offer = (
      host: string,
      severity: string | undefined,
      stealer: number,
      enabled = true,
    ) => marks.offer(row(store, host, severity, stealer), enabled);
    return { store, marks, offer };
  }

  it("one walk takes the queued hosts", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    offer("MAIL.example.com", "medium", 0);
    expect(marks.next(T0, true)).toEqual(
      new Set(["vpn.example.com", "mail.example.com"]),
    );
  });

  it("nothing queued means no walk", () => {
    const { marks, offer } = setup();
    expect(marks.next(T0, true)).toBeUndefined();
    offer("low.example.com", "low", 0);
    offer("clean.example.com", undefined, 0);
    expect(marks.next(T0, true)).toBeUndefined();
  });

  it("a batch is walked once and not again", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    expect(marks.next(T0, true)).toBeDefined();
    expect(marks.next(T0, true)).toBeUndefined();
  });

  it("hosts checked while the setting is off are not collected", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2, false);
    expect(marks.next(T0, true)).toBeUndefined();
  });

  it("turned off before the walk drops the batch", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    expect(marks.next(T0, false)).toBeUndefined();
    expect(marks.next(T0, true)).toBeUndefined();
  });

  it("a host whose risk fell is left alone", () => {
    const { store, marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    const later = row(store, "vpn.example.com", undefined, 0);
    expect(marks.next(T0, true)?.has("vpn.example.com")).toBe(true);
    expect(highlightMark(later, "", undefined)).toBeUndefined();
  });

  it("a closed copy collects nothing", () => {
    const { marks, offer } = setup();
    marks.close();
    offer("vpn.example.com", "high", 2);
    expect(marks.next(T0, true)).toBeUndefined();
  });

  it("a slow walk makes the next one wait five minutes", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    marks.next(T0, true);
    marks.walked(T0, 301);
    offer("mail.example.com", "high", 2);
    expect(marks.next(T0 + 31_000, true)).toBeUndefined();
    expect(marks.next(T0 + 5 * 60_000 + 31_000, true)).toEqual(
      new Set(["mail.example.com"]),
    );
  });

  it("a fast walk is followed after 30 seconds", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    marks.next(T0, true);
    marks.walked(T0, 300);
    offer("mail.example.com", "high", 2);
    expect(marks.next(T0 + 1_000, true)).toBeUndefined();
    expect(marks.next(T0 + 31_000, true)).toEqual(
      new Set(["mail.example.com"]),
    );
  });

  it("a fast walk repeats on the next tick, every 30 seconds not every 60", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    marks.next(T0, true);
    marks.walked(T0, 5);
    offer("mail.example.com", "high", 2);
    expect(marks.next(T0 + HistoryMarks.PERIOD_MS, true)).toBeDefined();
  });

  it("a negative clock does not block the first walk", () => {
    const { marks, offer } = setup();
    offer("vpn.example.com", "high", 2);
    expect(marks.next(-5_000_000_000_000, true)).toBeDefined();
  });

  // The walk itself (oneWalkMarksTheQueuedHostsAndKeepsNothing, anItemThatCannotBeReadIsSkippedAndLoggedOnce,
  // aClosedMarkerStopsAWalkInProgress, and this block's cases end to end) is ported with the Caido hook, in
  // backend/test/caido/traffic-hook.test.ts, which also says why theTimerTicksEvery30SecondsUntilClosed is not ported.
});
