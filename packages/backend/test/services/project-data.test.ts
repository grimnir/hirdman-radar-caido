import { type HostResult, hostResult, type LoginPage, ResultStore } from "core";
import { describe, expect, it } from "vitest";

import { ProjectData } from "../../src/services/project-data";

const NOW = Date.parse("2026-11-29T12:00:00Z");

function checked(host: string, at: number): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status: "CHECKED",
    stealer: 3,
    checkedAt: at,
  });
}

function storeOf(rows: readonly HostResult[]): ResultStore {
  const s = new ResultStore();
  s.restore(rows);
  return s;
}

/** A project's data over an empty store, as a failed load left it, with every save it queues. */
function failedLoad(): {
  pd: ProjectData;
  saved: { rows: HostResult[]; removed: string[] }[];
} {
  const saved: { rows: HostResult[]; removed: string[] }[] = [];
  const pd = new ProjectData("p1", new ResultStore(), true, {
    saveRows: (_id, rows, removed) => {
      saved.push({ rows: [...rows], removed: [...removed] });
    },
    saveDomain: () => undefined,
    rowsChanged: () => undefined,
    domainsChanged: () => undefined,
  });
  return { pd, saved };
}

describe("ProjectData", () => {
  it("a reload after a failed load merges as an import: a saved check beats a host found since, a newer check wins", () => {
    const { pd, saved } = failedLoad();
    pd.store.found("example.com", ["x.example.com", "y.example.com"]);
    pd.store.restore([checked("z.example.com", NOW)]);
    saved.length = 0;
    const loaded = storeOf([
      checked("x.example.com", NOW - 60_000),
      checked("z.example.com", NOW - 60_000),
      checked("w.example.com", NOW - 60_000),
    ]);
    pd.adopt(loaded);
    const status = Object.fromEntries(
      pd.store.all().map((r) => [r.host, [r.status, r.checkedAt]]),
    );
    expect(status).toEqual({
      "x.example.com": ["CHECKED", NOW - 60_000],
      "y.example.com": ["FOUND", undefined],
      "z.example.com": ["CHECKED", NOW],
      "w.example.com": ["CHECKED", NOW - 60_000],
    });
    expect(pd.loadFailed).toBe(false);
    // Only the session's rows that won are saved again.
    expect(saved.flatMap((s) => s.rows.map((r) => r.host)).sort()).toEqual([
      "y.example.com",
      "z.example.com",
    ]);
  });

  it("a reload keeps the triage and a better login page noted while the load had failed", () => {
    const { pd, saved } = failedLoad();
    const form: LoginPage = {
      kind: "PASSWORD_FORM",
      label: "Password form",
      path: "/login",
    };
    const known: LoginPage = {
      kind: "KNOWN_PATH",
      label: "Outlook Web",
      path: "/owa/",
    };
    pd.store.found("example.com", [
      "x.example.com",
      "y.example.com",
      "z.example.com",
    ]);
    pd.store.triage(["x.example.com"], () => ({
      status: "IN_PROGRESS",
      note: "Call the owner.",
    }));
    pd.store.noteLogin("x.example.com", known);
    pd.store.noteLogin("y.example.com", form);
    saved.length = 0;
    pd.adopt(
      storeOf([
        hostResult({ ...checked("x.example.com", NOW - 60_000), login: form }),
        hostResult({ ...checked("y.example.com", NOW - 60_000), login: known }),
        hostResult({
          ...checked("z.example.com", NOW - 60_000),
          triage: { status: "IN_PROGRESS", note: "saved" },
        }),
      ]),
    );
    const x = pd.store.host("x.example.com");
    expect([x?.status, x?.triage, x?.login]).toEqual([
      "CHECKED",
      { status: "IN_PROGRESS", note: "Call the owner." },
      known,
    ]);
    // The saved login page says more, and a session row without a triage keeps the saved one.
    expect(pd.store.host("y.example.com")?.login).toEqual(known);
    expect(pd.store.host("z.example.com")?.triage.note).toBe("saved");
    // The saved check with the session's triage and login page is saved; the rows left as saved are not.
    expect(saved.flatMap((b) => b.rows.map((r) => r.host))).toEqual([
      "x.example.com",
    ]);
  });

  it("changes while a reload runs wait for it: dropped into the merge when it works, saved when it fails", () => {
    const { pd, saved } = failedLoad();
    pd.holdSaves();
    pd.store.found("example.com", ["x.example.com"]);
    expect(saved).toEqual([]);
    pd.adopt(storeOf([checked("x.example.com", NOW - 60_000)]));
    expect(pd.store.host("x.example.com")?.status).toBe("CHECKED");
    expect(saved).toEqual([]);

    const again = failedLoad();
    again.pd.holdSaves();
    again.pd.store.found("example.com", ["y.example.com"]);
    expect(again.saved).toEqual([]);
    again.pd.releaseSaves();
    expect(again.saved.map((s) => s.rows.map((r) => r.host))).toEqual([
      ["y.example.com"],
    ]);
    // The hold is over: later changes are saved as they come.
    again.pd.store.found("example.com", ["v.example.com"]);
    expect(again.saved).toHaveLength(2);
  });
});
