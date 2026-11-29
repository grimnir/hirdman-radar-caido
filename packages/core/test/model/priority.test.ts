import { describe, expect, it } from "vitest";

import {
  hostWithoutCounts,
  ResultStore,
  rowsToJson,
  typeLabel,
  withPriority,
} from "../../src/index";
import { load } from "../support/project-load";
import { check, finding, T1 } from "../support/store-samples";

describe("priority", () => {
  it("foundHostsKeepThePriorityTheServerGaveAndAnOlderServerGivesNone", () => {
    const s = new ResultStore();
    s.found(
      "example.com",
      ["vpn.example.com", "blog.example.com", "x.example.com"],
      new Map([
        ["vpn.example.com", 3],
        ["blog.example.com", 0],
      ]),
    );
    expect(s.host("vpn.example.com")!.priority).toBe(3);
    expect(s.host("blog.example.com")!.priority).toBe(0);
    expect(s.host("x.example.com")!.priority).toBeUndefined();
    expect(typeLabel(s.host("vpn.example.com")!)).toBe("Remote access");
    expect(typeLabel(s.host("blog.example.com")!)).toBe("Other");
    expect(typeLabel(s.host("x.example.com")!)).toBe("");
  });

  it("theLabelsAreTheFourTypes", () => {
    const r = hostWithoutCounts(
      "a.example.com",
      "example.com",
      "FOUND",
      undefined,
    );
    expect([0, 1, 2, 3].map((p) => typeLabel(withPriority(r, p)))).toEqual([
      "Other",
      "API/dev",
      "Business systems",
      "Remote access",
    ]);
    expect(
      withPriority(r, 7).priority,
      "a priority the contract does not have is none",
    ).toBeUndefined();
    expect(withPriority(r, -1).priority).toBeUndefined();
  });

  it("aRowThatExistsGetsTheNewPriorityAndKeepsItsCheck", () => {
    const s = new ResultStore();
    s.apply(
      "example.com",
      check("vpn.example.com", true, 2, finding("stealer_logs", "high")),
      T1,
    );
    let changes = 0;
    const announced: string[][] = [];
    s.addListener(() => changes++);
    s.addFoundListener((h) => announced.push([...h]));
    s.found(
      "example.com",
      ["vpn.example.com"],
      new Map([["vpn.example.com", 3]]),
    );
    const r = s.host("vpn.example.com")!;
    expect(r.priority).toBe(3);
    expect(r.status).toBe("CHECKED");
    expect(r.stealer).toBe(2);
    expect(changes).toBe(1);
    expect(announced, "no new host").toEqual([]);
    s.found(
      "example.com",
      ["vpn.example.com"],
      new Map([["vpn.example.com", 3]]),
    );
    expect(changes, "the same priority is no change").toBe(1);
    s.found("example.com", ["vpn.example.com"], new Map());
    expect(
      s.host("vpn.example.com")!.priority,
      "no word from the server keeps the old one",
    ).toBe(3);
  });

  it("aCheckKeepsThePriorityOfItsRow", () => {
    const s = new ResultStore();
    s.found(
      "example.com",
      ["vpn.example.com"],
      new Map([["vpn.example.com", 3]]),
    );
    const r = s.apply("example.com", check("vpn.example.com", true, 0), T1)!;
    expect(r.priority).toBe(3);
    const failed = s.apply(
      "example.com",
      check("vpn.example.com", false, 0),
      T1,
    )!;
    expect(failed.priority).toBe(3);
  });

  it("thePriorityIsSavedInTheProjectBlockAndOldRowsLoadWithoutIt", () => {
    const s = new ResultStore();
    s.found(
      "example.com",
      ["vpn.example.com", "x.example.com"],
      new Map([["vpn.example.com", 3]]),
    );
    s.apply("example.com", check("mail.example.com", true, 0), T1);
    s.found(
      "example.com",
      ["mail.example.com"],
      new Map([["mail.example.com", 2]]),
    );
    const json = rowsToJson(s.all(), new Map(), new Map());
    expect(json.split('"priority"').length - 1, json).toBe(2);
    const { store: back, errors } = load(json);
    expect(errors).toEqual([]);
    expect(back.host("vpn.example.com")!.priority).toBe(3);
    expect(back.host("x.example.com")!.priority).toBeUndefined();
    expect(back.host("mail.example.com")!.priority).toBe(2);
    expect(back.all()).toEqual(s.all());
  });

  it("aSavedPriorityOutOfRangeLoadsAsNone", () => {
    const json =
      '{"v":3,"header":{},"texts":[],"hosts":[{"host":"a.example.com","domain":"example.com",' +
      '"status":"FOUND","priority":9,"findings":[],"sources":[]}]}';
    const { store } = load(json);
    expect(store.host("a.example.com")!.priority).toBeUndefined();
  });
});
