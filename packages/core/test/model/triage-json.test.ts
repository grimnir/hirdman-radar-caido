import { describe, expect, it } from "vitest";

import {
  type HostResult,
  ResultStore,
  rowsToJson,
  triage,
  TRIAGE_NONE,
} from "../../src/index";
import { load } from "../support/project-load";

interface SavedRow {
  host: string;
  [key: string]: unknown;
}

function store(): ResultStore {
  const s = new ResultStore();
  s.found("example.com", ["a.example.com", "b.example.com", "c.example.com"]);
  s.triage(["a.example.com"], () =>
    triage("IN_PROGRESS", "asked the client\nsecond line"),
  );
  s.triage(["b.example.com"], () => triage("IGNORED", ""));
  return s;
}

function write(rows: readonly HostResult[]): string {
  return rowsToJson(rows, new Map(), new Map());
}

function host(json: string, name: string): SavedRow {
  const hosts = (JSON.parse(json) as { hosts: SavedRow[] }).hosts;
  const found = hosts.find((h) => h.host === name);
  if (found === undefined) throw new Error(name);
  return found;
}

describe("triage in the project block", () => {
  it("triageRoundTripsInTheProjectBlock", () => {
    const s = store();
    const { store: back, errors } = load(write(s.all()));
    expect(errors).toEqual([]);
    expect(back.all()).toEqual(s.all());
    expect(back.host("a.example.com")!.triage).toEqual(
      triage("IN_PROGRESS", "asked the client\nsecond line"),
    );
    expect(back.host("b.example.com")!.triage).toEqual(triage("IGNORED", ""));
  });

  it("aNewRowWithoutANoteWritesNothing", () => {
    const json = write(store().all());
    const c = host(json, "c.example.com");
    expect("triage" in c).toBe(false);
    expect("note" in c).toBe(false);
    const b = host(json, "b.example.com");
    expect(b.triage).toBe("IGNORED");
    expect("note" in b).toBe(false);
    const a = host(json, "a.example.com");
    expect(a.triage).toBe("IN_PROGRESS");
  });

  it("rowsWithoutTriageLoadAsNewWithNoNote", () => {
    // A row as 0.1, 0.2 and 0.3 without triage wrote it.
    const row =
      '{"host":"a.example.com","domain":"example.com",' +
      '"status":"CLEAN","stealer":0,"work":0,"personal":0,"db_records":0,"findings":[],"sources":[]}';
    const json = `{"v":3,"texts":[],"hosts":[${row}]}`;
    const first = load(json);
    expect(first.errors).toEqual([]);
    expect(first.store.host("a.example.com")!.triage).toEqual(TRIAGE_NONE);
    const v2 = load(`{"v":2,"texts":[],"hosts":[${row}]}`);
    expect(v2.store.host("a.example.com")!.triage).toEqual(TRIAGE_NONE);
    expect(v2.errors).toEqual([]);
  });

  it("anUnknownStatusIsNewAndALongNoteIsCut", () => {
    const json =
      '{"v":3,"texts":[],"hosts":[{"host":"a.example.com","domain":"example.com",' +
      `"status":"FOUND","triage":"POSTPONED","note":"${"n".repeat(900)}"},` +
      '{"host":"b.example.com","domain":"example.com","status":"FOUND","triage":7,"note":[1]}]}';
    const { store: s, errors } = load(json);
    const a = s.host("a.example.com")!.triage;
    expect(a.status).toBe("NEW");
    expect(a.note).toHaveLength(500);
    expect(
      s.host("b.example.com"),
      `a row with a damaged triage is not lost: ${errors.join()}`,
    ).toBeDefined();
    expect(s.host("b.example.com")!.triage).toEqual(TRIAGE_NONE);
  });

  it("aBlockWithTriageStillLoadsInTheReaderOfRowsWithoutIt", () => {
    // What a plugin of this series without triage reads: the shape of its row, unknown fields skipped.
    const older = JSON.parse(write(store().all())) as {
      v: number;
      hosts: {
        host: string;
        domain: string;
        status: string;
        stealer: number;
      }[];
    };
    expect(older.hosts).toHaveLength(3);
    expect(older.v).toBe(3);
    expect(older.hosts[0]!.host).toBe("a.example.com");
  });
});
