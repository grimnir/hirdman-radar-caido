import { describe, expect, it } from "vitest";

import {
  editTriage,
  f2Applies,
  ResultStore,
  setTriageStatus,
  STATUS_MENU,
  triage,
  TRIAGE_NONE,
  triageItems,
  type TriageStatus,
} from "../../src/index";
import { checked, D } from "../support/view-samples";

function setup(): { store: ResultStore; triageOf: (h: string) => unknown } {
  const store = new ResultStore();
  for (const h of ["a.example.com", "b.example.com", "c.example.com"]) {
    checked(store, h, 0, 0, 0, 0, 0);
  }
  return { store, triageOf: (h) => store.host(h)!.triage };
}

describe("triage actions", () => {
  it("oneRowIsEditedWithItsStatusAndNote", async () => {
    const { store, triageOf } = setup();
    store.triage(["a.example.com"], () => triage("IN_PROGRESS", "first note"));
    const asked: string[] = [];
    await editTriage(store, ["a.example.com"], (current, hosts) => {
      asked.push(`${current.status}/${current.note}/${hosts}`);
      return triage("DONE", "second note");
    });
    expect(asked).toEqual(["IN_PROGRESS/first note/1"]);
    expect(triageOf("a.example.com")).toEqual(triage("DONE", "second note"));
    expect(triageOf("b.example.com")).toEqual(TRIAGE_NONE);
  });

  it("cancellingChangesNothing", async () => {
    const { store, triageOf } = setup();
    await editTriage(store, ["a.example.com"], () => undefined);
    expect(triageOf("a.example.com")).toEqual(TRIAGE_NONE);
  });

  it("severalRowsGetOnlyTheStatusAndKeepTheirOwnNotes", async () => {
    const { store, triageOf } = setup();
    store.triage(["a.example.com"], () => triage("IN_PROGRESS", "note of a"));
    let count = 0;
    await editTriage(store, ["a.example.com", "b.example.com"], (_c, hosts) => {
      count = hosts;
      return triage("IGNORED", "this note is not for several rows");
    });
    expect(count).toBe(2);
    expect(triageOf("a.example.com")).toEqual(triage("IGNORED", "note of a"));
    expect(triageOf("b.example.com")).toEqual(triage("IGNORED", ""));
    expect(triageOf("c.example.com")).toEqual(TRIAGE_NONE);
  });

  it("theDialogStartsFromTheStoreNotTheTable", async () => {
    const { store } = setup();
    store.triage(["b.example.com"], () => triage("REPORTED", "from the store"));
    let seen = "";
    await editTriage(store, ["b.example.com", "a.example.com"], (c) => {
      seen = c.note;
      return undefined;
    });
    expect(seen).toBe("from the store");
    // no selection: no dialog
    let asked = false;
    await editTriage(store, [], () => {
      asked = true;
      return undefined;
    });
    expect(asked).toBe(false);
  });

  it("theStatusMenuSetsOneStatusOnAllSelectedRowsAndKeepsTheNotes", () => {
    const { store, triageOf } = setup();
    store.triage(["c.example.com"], () => triage("NEW", "kept"));
    expect(STATUS_MENU.map((s) => s.label)).toEqual([
      "New",
      "In progress",
      "Done",
      "Ignored",
      "Reported",
    ]);
    const status: TriageStatus = STATUS_MENU[4]!.status;
    setTriageStatus(store, ["b.example.com", "c.example.com"], status);
    expect(triageOf("b.example.com")).toEqual(triage("REPORTED", ""));
    expect(triageOf("c.example.com")).toEqual(triage("REPORTED", "kept"));
  });

  it("theItemsFollowTheSelection", () => {
    const none = triageItems(0);
    expect(none.editEnabled).toBe(false);
    expect(none.statusEnabled).toBe(false);
    const one = triageItems(1);
    expect(one.editEnabled).toBe(true);
    expect(one.editText).toBe("Triage and note...");
    const two = triageItems(2);
    expect(two.statusEnabled).toBe(true);
    expect(two.editText).toBe("Triage status of 2 hosts...");
    expect(D).toBe("example.com");
  });

  it("f2OpensTheDialogOnlyOnTheTriageCell", () => {
    expect(f2Applies("Host")).toBe(false);
    expect(f2Applies("Triage")).toBe(true);
  });

  // not ported: theFormHoldsTheStatusesAndCapsTheNoteAtFiveHundredCharacters: the Swing form of TriageDialog (Task 25);
  // the 500 character cap of the note is MAX_NOTE and is covered by the triage model tests.
});
