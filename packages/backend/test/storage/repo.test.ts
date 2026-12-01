/* eslint-disable compat/compat -- tests run in Node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DOMAIN_HISTORY_EMPTY,
  domainCard,
  historyEntry,
  historyWith,
  MAX_ROWS,
  parseSavedScan,
  type PlannedFinding,
  ResultStore,
  rowToJson,
  triage,
} from "core";
import { describe, expect, it } from "vitest";

import { TestClock } from "../../../core/test/fakes/test-clock";
import { type FindingRecord, Repo, StaleBatch } from "../../src/storage/repo";
import { RETRY_MS, SaveScheduler } from "../../src/storage/save-scheduler";
import { migrate } from "../../src/storage/schema";
import { NodeDb, NodePool } from "../fakes/node-db";

import {
  apply,
  NOW,
  P1,
  P2,
  plainCheck,
  reopen,
  richCheck,
  setup,
} from "./samples";

// Ports the parts of Java ProjectStoreTest that are about what is saved and what loads. Burp kept one JSON block per
// domain under a key of the project file; here every host is one row of the hosts table, keyed by project and host,
// and its row_json is the codec's rowToJson.

const CARD = domainCard({
  emails: 120,
  urls: 45,
  risk: "high",
  found: 612,
  checked: 400,
});

function plannedFinding(host: string, kind: string): PlannedFinding {
  return {
    host,
    kind,
    dedupeKey: `hirdman-radar:${host}:${kind}`,
    title: "Hirdman Radar: Host found in infostealer logs",
    description: "12 records for <b>this</b> host",
    severity: "HIGH",
    loginPage: false,
  };
}

const SAVED_SCAN = parseSavedScan({
  domain: "example.com",
  status: "done",
  scanned_at: "2026-11-01T10:00:00Z",
  db_stats: {
    domain: "example.com",
    email_count: 120,
    url_count: 45,
    total: 165,
    risk: "high",
  },
  domain_check: {
    domain: "example.com",
    hc_corp_found: 1,
    hc_origin_found: 2,
    db_email_count: 3,
    db_url_count: 4,
    stealer_count: 5,
    hc_checked: true,
    findings: [
      {
        kind: "stealer_logs",
        severity: "high",
        confidence: "firm",
        name: "Infostealer logs",
        detail: "5 records",
        background: "<p>b</p>",
        remediation: "<p>r</p>",
        review: "Look at it",
      },
    ],
    breach_sources: [{ name: "Collection #1", date: "2019-01", count: 2 }],
    scanned_at: "2026-11-01T09:00:00Z",
    replayed: false,
  },
  subdomains: [
    {
      domain: "a.example.com",
      hc_corp_found: 0,
      stealer_count: 0,
      findings: [],
      breach_sources: [],
    },
  ],
  subdomain_limit: { count: 400, discovered: 612 },
  summary: { total_subdomains: 612, unchecked_hosts: 3 },
});

describe("repo", () => {
  it("a saved row reloads equal", async () => {
    const s = await setup();
    const live = new ResultStore();
    const rich = apply(live, "example.com", richCheck("vpn.example.com"), NOW);
    live.found(
      "example.com",
      ["blog.example.com"],
      new Map([["blog.example.com", 2]]),
    );
    const found = live.host("blog.example.com")!;
    await s.repo.saveRows(P1, [rich, found], []);
    const { store } = await reopen(s).loadProject(P1);
    expect(store.all()).toEqual([rich, found]);
    expect(s.db.rows("hosts")).toEqual([
      {
        project_id: P1,
        host: "vpn.example.com",
        domain: "example.com",
        row_json: rowToJson(rich),
      },
      {
        project_id: P1,
        host: "blog.example.com",
        domain: "example.com",
        row_json: rowToJson(found),
      },
    ]);
    expect(s.logs).toEqual([]);
  });

  it("two projects never see each other's rows, domains, Private or findings", async () => {
    const s = await setup();
    const one = new ResultStore();
    const a = apply(one, "example.com", plainCheck("a.example.com"));
    const two = new ResultStore();
    const b = apply(two, "example.com", plainCheck("a.example.com", 9));
    await s.repo.saveRows(P1, [a], []);
    await s.repo.saveRows(P2, [b], []);
    await s.repo.saveDomain(P1, "example.com", CARD);
    await s.repo.setProjectState(P1, {
      private: true,
      scopeId: "scope-1",
      runningServerJobs: ["abc"],
    });
    await s.repo.findings.put({
      projectId: P1,
      host: "a.example.com",
      kind: "stealer_logs",
      state: "pending",
      payload: plannedFinding("a.example.com", "stealer_logs"),
    });

    const loaded1 = (await s.repo.loadProject(P1)).store;
    const loaded2 = (await s.repo.loadProject(P2)).store;
    expect(loaded1.all()).toEqual([a]);
    expect(loaded2.all()).toEqual([b]);
    expect(loaded1.card("example.com")).toEqual(CARD);
    expect(loaded2.card("example.com")).toBeUndefined();
    expect(await s.repo.projectState(P2)).toEqual({
      private: false,
      runningServerJobs: [],
    });
    expect(
      await s.repo.findings.get(P2, "a.example.com", "stealer_logs"),
    ).toBeUndefined();
    expect(await s.repo.findings.pending(P2)).toEqual([]);
    expect(await s.repo.findings.pending(P1)).toHaveLength(1);

    // A removal in one project leaves the same host of the other alone.
    await s.repo.saveRows(P2, [], ["a.example.com"]);
    expect((await s.repo.loadProject(P1)).store.all()).toEqual([a]);
    expect((await s.repo.loadProject(P2)).store.all()).toEqual([]);
  });

  it("seen in responses is not stored", async () => {
    const s = await setup();
    const live = new ResultStore();
    live.foundSeen("example.com", ["web.example.com"]);
    expect(live.seenInResponses("web.example.com")).toBe(true);
    await s.repo.saveRows(P1, live.all(), []);
    const { store } = await reopen(s).loadProject(P1);
    expect(store.host("web.example.com")?.status).toBe("FOUND");
    expect(store.seenInResponses("web.example.com")).toBe(false);
    const saved = JSON.stringify(s.db.rows("hosts"));
    expect(saved).not.toMatch(/seen|response/i);
  });

  it("orphanProjects counts projects with rows that Caido no longer lists", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    expect(await s.repo.orphanProjects([])).toBe(0);
    await s.repo.saveRows(P1, [a], []);
    await s.repo.saveRows(P2, [a], []);
    await s.repo.saveRows("gone-1", [a], []);
    await s.repo.saveDomain("gone-2", "example.com", CARD);
    await s.repo.setProjectState("gone-3", { runningServerJobs: ["abc"] });
    await s.repo.findings.put({
      projectId: "gone-4",
      host: "a.example.com",
      kind: "stealer_logs",
      state: "created",
      findingId: "7",
    });
    expect(await s.repo.orphanProjects([P1, P2])).toBe(4);
    expect(await s.repo.orphanProjects([P1, P2, "gone-1", "gone-4"])).toBe(2);
    expect(await s.repo.orphanProjects([])).toBe(6);
    // Settings are global, so they belong to no project.
    await s.repo.setSetting("serverUrl", "https://radar.example.com");
    expect(await s.repo.orphanProjects([])).toBe(6);
  });

  it("serverJobProjects lists the projects with server jobs left running, each once", async () => {
    const s = await setup();
    expect(await s.repo.serverJobProjects()).toEqual([]);
    await s.repo.setProjectState(P1, { runningServerJobs: ["abc", "def"] });
    await s.repo.setProjectState(P2, { private: true });
    await s.repo.setProjectState("gone-1", { runningServerJobs: ["x"] });
    await s.repo.setProjectState("gone-1", { runningServerJobs: [] });
    s.db.sync.exec(
      "INSERT INTO project_state (project_id, private, state_json) VALUES ('odd', 0, '{not json')",
    );
    expect(await s.repo.serverJobProjects()).toEqual([P1]);
  });

  it("pendingCounts counts the pending findings of every project", async () => {
    const s = await setup();
    expect(await s.repo.findings.pendingCounts()).toEqual(new Map());
    const put = (
      projectId: string,
      host: string,
      state: "pending" | "created",
      ifInScope = false,
    ) =>
      s.repo.findings.put({
        projectId,
        host,
        kind: "stealer_logs",
        state,
        payload: plannedFinding(host, "stealer_logs"),
        ifInScope,
      });
    await put(P1, "a.example.com", "pending");
    await put(P1, "b.example.com", "pending");
    await put(P1, "c.example.com", "created");
    await put(P1, "d.example.com", "pending", true);
    await put(P2, "a.example.com", "pending", true);
    // Those that wait for their host's scope are counted apart: some of them may never be made.
    expect(await s.repo.findings.pendingCounts()).toEqual(
      new Map([
        [P1, { findings: 2, ifInScope: 1 }],
        [P2, { findings: 0, ifInScope: 1 }],
      ]),
    );
  });

  it("settings are global and come back as they were saved", async () => {
    const s = await setup();
    expect(await s.repo.getSetting("options")).toBeUndefined();
    const options = {
      serverUrl: "https://radar.example.com",
      every: 3,
      on: true,
    };
    await s.repo.setSetting("options", options);
    await s.repo.setSetting("note", "it's");
    expect(await reopen(s).getSetting("options")).toEqual(options);
    expect(await reopen(s).getSetting("note")).toBe("it's");
    await s.repo.setSetting("note", "changed");
    expect(await s.repo.getSetting("note")).toBe("changed");
    await s.repo.setSetting("note", undefined);
    expect(await s.repo.getSetting("note")).toBeUndefined();
    expect(s.db.rows("settings")).toEqual([
      { key: "options", value: JSON.stringify(options) },
    ]);
  });

  it("a setting that is no JSON reads as unset and is logged", async () => {
    const s = await setup();
    s.db.sync.exec("INSERT INTO settings (key, value) VALUES ('odd', '{no')");
    expect(await s.repo.getSetting("odd")).toBeUndefined();
    expect(s.logs).toEqual([
      "Hirdman Radar: the saved setting odd could not be read, the default is used",
    ]);
  });

  it("running server jobs and the scope are stored exactly, per project", async () => {
    const s = await setup();
    expect(await s.repo.projectState(P1)).toEqual({
      private: false,
      runningServerJobs: [],
    });
    await s.repo.setProjectState(P1, {
      runningServerJobs: ["abc", "def", "abc"],
    });
    await s.repo.setProjectState(P2, { scopeId: "scope-2" });
    expect(await reopen(s).projectState(P1)).toEqual({
      private: false,
      runningServerJobs: ["abc", "def", "abc"],
    });
    expect(await reopen(s).projectState(P2)).toEqual({
      private: false,
      scopeId: "scope-2",
      runningServerJobs: [],
    });
    await s.repo.setProjectState(P1, { runningServerJobs: [] });
    expect((await s.repo.projectState(P1)).runningServerJobs).toEqual([]);
  });

  it("a partial state change keeps the other parts, and an explicit undefined clears the scope", async () => {
    const s = await setup();
    await s.repo.setProjectState(P1, {
      private: true,
      scopeId: "scope-1",
      runningServerJobs: ["abc"],
    });
    await s.repo.setProjectState(P1, { runningServerJobs: ["def"] });
    expect(await s.repo.projectState(P1)).toEqual({
      private: true,
      scopeId: "scope-1",
      runningServerJobs: ["def"],
    });
    await s.repo.setProjectState(P1, { private: false });
    expect(await s.repo.projectState(P1)).toEqual({
      private: false,
      scopeId: "scope-1",
      runningServerJobs: ["def"],
    });
    await s.repo.setProjectState(P1, { scopeId: undefined });
    expect(await s.repo.projectState(P1)).toEqual({
      private: false,
      runningServerJobs: ["def"],
    });
    expect(s.db.rows("project_state")).toEqual([
      {
        project_id: P1,
        private: 0,
        scope_id: null,
        state_json: '{"runningServerJobs":["def"]}',
      },
    ]);
  });

  it("changes of one project's state made at once all land", async () => {
    const s = await setup();
    await Promise.all([
      s.repo.setProjectState(P1, { private: true }),
      s.repo.setProjectState(P1, { scopeId: "scope-1" }),
      s.repo.setProjectState(P1, { runningServerJobs: ["abc"] }),
    ]);
    expect(await s.repo.projectState(P1)).toEqual({
      private: true,
      scopeId: "scope-1",
      runningServerJobs: ["abc"],
    });
  });

  it("a saved state that cannot be read gives the defaults and a log line", async () => {
    const s = await setup();
    s.db.sync.exec(
      `INSERT INTO project_state (project_id, private, state_json) VALUES ('${P1}', 1, '{"runningServerJobs":"abc","scopeId":7}')`,
    );
    s.db.sync.exec(
      `INSERT INTO project_state (project_id, private, state_json) VALUES ('${P2}', 0, 'nope')`,
    );
    expect(await s.repo.projectState(P1)).toEqual({
      private: true,
      runningServerJobs: [],
    });
    expect(await s.repo.projectState(P2)).toEqual({
      private: false,
      runningServerJobs: [],
    });
    expect(s.logs).toEqual([
      "Hirdman Radar: the saved state of a project could not be read in full",
      "Hirdman Radar: the saved state of a project could not be read in full",
    ]);
  });

  it("finding records come back as saved and pending lists only the pending ones of the project", async () => {
    const s = await setup();
    const pending: FindingRecord = {
      projectId: P1,
      host: "a.example.com",
      kind: "stealer_logs",
      state: "pending",
      payload: plannedFinding("a.example.com", "stealer_logs"),
    };
    const created: FindingRecord = {
      projectId: P1,
      host: "a.example.com",
      kind: "work_accounts",
      state: "created",
      findingId: "42",
      requestId: "17",
    };
    await s.repo.findings.put(pending);
    await s.repo.findings.put(created);
    await s.repo.findings.put({
      ...pending,
      projectId: P2,
      kind: "login_page",
    });
    expect(
      await reopen(s).findings.get(P1, "a.example.com", "stealer_logs"),
    ).toEqual(pending);
    expect(
      await reopen(s).findings.get(P1, "a.example.com", "work_accounts"),
    ).toEqual(created);
    expect(await s.repo.findings.pending(P1)).toEqual([pending]);
    // A later put replaces the record whole.
    await s.repo.findings.put({
      projectId: P1,
      host: "a.example.com",
      kind: "stealer_logs",
      state: "created",
      findingId: "43",
    });
    expect(await s.repo.findings.pending(P1)).toEqual([]);
    expect(
      await s.repo.findings.get(P1, "a.example.com", "stealer_logs"),
    ).toEqual({
      projectId: P1,
      host: "a.example.com",
      kind: "stealer_logs",
      state: "created",
      findingId: "43",
    });
  });

  it("a login page payload keeps its page, and the request ids of a host's records are listed", async () => {
    const s = await setup();
    const login: PlannedFinding = {
      ...plannedFinding("a.example.com", "login_page"),
      loginPage: true,
      login: { kind: "KNOWN_PATH", label: "Outlook on the web", path: "/owa/" },
    };
    await s.repo.findings.put({
      projectId: P1,
      host: "a.example.com",
      kind: "login_page",
      state: "pending",
      payload: login,
    });
    expect((await reopen(s).findings.pending(P1))[0]?.payload).toEqual(login);
    // A page the plugin does not write makes the payload unreadable; one saved before the page was kept has none.
    const json = (host: string, extra: string): string =>
      `'{"host":"${host}","kind":"login_page","dedupeKey":"k","title":"t","description":"d","severity":"LOW","loginPage":true${extra}}'`;
    for (const [host, extra] of [
      [
        "b.example.com",
        ',"login":{"kind":"KNOWN_PATH","label":"Outlook on the web","path":"/owa/x"}',
      ],
      ["c.example.com", ',"loginPath":"/owa/"'],
    ] as const) {
      s.db.sync.exec(
        `INSERT INTO created_findings (project_id, host, kind, state, payload_json) VALUES ('${P2}', '${host}', 'login_page', 'pending', ${json(host, extra)})`,
      );
    }
    expect(
      (await s.repo.findings.pending(P2)).map((r) => [
        r.host,
        r.payload?.loginPage,
        r.payload?.login,
      ]),
    ).toEqual([
      ["b.example.com", undefined, undefined],
      ["c.example.com", true, undefined],
    ]);
    expect(s.logs).toEqual([
      "Hirdman Radar: a saved finding could not be read in full",
    ]);
    for (const [kind, requestId, projectId, host] of [
      ["stealer_logs", "7", P1, "a.example.com"],
      ["work_accounts", "9", P1, "a.example.com"],
      ["stealer_logs", "8", P1, "b.example.com"],
      ["stealer_logs", "6", P2, "a.example.com"],
    ] as const) {
      await s.repo.findings.put({
        projectId,
        host,
        kind,
        state: "created",
        requestId,
      });
    }
    expect(await s.repo.findings.requestIds(P1, "a.example.com")).toEqual([
      "7",
      "9",
    ]);
    expect(await s.repo.findings.requestIds(P1, "c.example.com")).toEqual([]);
  });

  it("a SQL NULL that Caido hands back as an empty text reads as no value, without a log line", async () => {
    const s = await setup(new NodeDb({ nullAsEmpty: true }));
    await s.repo.findings.put({
      projectId: P1,
      host: "a.example.com",
      kind: "stealer_logs",
      state: "created",
      findingId: "5",
      requestId: "7",
    });
    await s.repo.findings.put({
      projectId: P1,
      host: "b.example.com",
      kind: "stealer_logs",
      state: "pending",
      payload: plannedFinding("b.example.com", "stealer_logs"),
    });
    expect(
      await s.repo.findings.get(P1, "a.example.com", "stealer_logs"),
    ).toEqual({
      projectId: P1,
      host: "a.example.com",
      kind: "stealer_logs",
      state: "created",
      findingId: "5",
      requestId: "7",
    });
    const pending = await s.repo.findings.pending(P1);
    expect(pending.map((r) => [r.host, r.findingId, r.requestId])).toEqual([
      ["b.example.com", undefined, undefined],
    ]);
    await s.repo.saveDomain(P1, "example.com", CARD);
    expect(await s.repo.savedScan(P1, "example.com")).toBeUndefined();
    expect(s.logs).toEqual([]);
  });

  it("a finding payload that cannot be read loads without it and is logged", async () => {
    const s = await setup();
    s.db.sync.exec(
      `INSERT INTO created_findings (project_id, host, kind, state, payload_json) VALUES ('${P1}', 'a.example.com', 'stealer_logs', 'pending', '{"host":1}')`,
    );
    expect(await s.repo.findings.pending(P1)).toEqual([
      {
        projectId: P1,
        host: "a.example.com",
        kind: "stealer_logs",
        state: "pending",
      },
    ]);
    expect(s.logs).toEqual([
      "Hirdman Radar: a saved finding could not be read in full",
    ]);
  });

  it("a domain's saved scan comes back equal, and a later card keeps it", async () => {
    const s = await setup();
    expect(await s.repo.savedScan(P1, "example.com")).toBeUndefined();
    await s.repo.saveDomain(
      P1,
      "example.com",
      undefined,
      undefined,
      SAVED_SCAN,
    );
    expect(await reopen(s).savedScan(P1, "example.com")).toEqual(SAVED_SCAN);
    await s.repo.saveDomain(P1, "example.com", CARD);
    expect(await s.repo.savedScan(P1, "example.com")).toEqual(SAVED_SCAN);
    expect(await s.repo.savedScan(P2, "example.com")).toBeUndefined();
    expect(s.logs).toEqual([]);
  });

  it("an empty card leaves the saved one, as the store does", async () => {
    const s = await setup();
    await s.repo.saveDomain(P1, "example.com", CARD);
    await s.repo.saveDomain(P1, "example.com", domainCard({}));
    const { store } = await s.repo.loadProject(P1);
    expect(store.card("example.com")).toEqual(CARD);
  });

  // --- Java ProjectStoreTest ---

  it("triage is saved with the row and comes back after a reload and an older row loads as new", async () => {
    const s = await setup();
    const live = new ResultStore();
    live.found("example.com", ["a.example.com", "b.example.com"]);
    live.triage(["a.example.com"], () => triage("DONE", "Checked by hand."));
    await s.repo.saveRows(P1, live.all(), []);
    expect(String(s.db.rows("hosts")[0]!["row_json"])).toContain(
      '"triage":"DONE"',
    );
    const again = (await reopen(s).loadProject(P1)).store;
    expect(again.host("a.example.com")?.triage).toEqual(
      triage("DONE", "Checked by hand."),
    );
    expect(again.host("b.example.com")?.triage).toEqual(triage("NEW", ""));
    // A row written before triage existed.
    const old = String(s.db.rows("hosts")[0]!["row_json"]).replace(
      /,"triage":"DONE"|,"note":"Checked by hand."/g,
      "",
    );
    s.db.sync
      .prepare("UPDATE hosts SET row_json = ? WHERE host = 'a.example.com'")
      .run(old);
    const older = (await reopen(s).loadProject(P1)).store;
    expect(older.host("a.example.com")?.triage).toEqual(triage("NEW", ""));
    expect(s.logs).toEqual([]);
  });

  it("the card of a domain is saved with its block and comes back with the rows", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    live.setCard("example.com", CARD);
    await s.repo.saveRows(P1, [a], []);
    await s.repo.saveDomain(P1, "example.com", live.card("example.com"));
    expect(String(s.db.rows("domains")[0]!["card_json"])).toBe(
      '{"emails":120,"urls":45,"risk":"high","found":612,"checked":400}',
    );
    const loaded = (await reopen(s).loadProject(P1)).store;
    expect(loaded.card("example.com")).toEqual(CARD);
    expect(loaded.all()).toEqual([a]);
    expect(s.logs).toEqual([]);
  });

  it("the history of a domain is saved in its header and comes back", async () => {
    const s = await setup();
    const live = new ResultStore();
    apply(live, "example.com", plainCheck("a.example.com"));
    live.recordCheck("example.com", Date.parse("2026-11-01T10:00:00Z"));
    await s.repo.saveRows(P1, live.all(), []);
    await s.repo.saveDomain(
      P1,
      "example.com",
      undefined,
      live.history("example.com"),
    );
    expect(String(s.db.rows("domains")[0]!["history_json"])).toContain(
      '[{"at":"2026-11-01T10:00:00Z"',
    );
    const loaded = (await reopen(s).loadProject(P1)).store;
    expect(loaded.history("example.com")).toEqual(live.history("example.com"));
    // A history saved later replaces it; the card is left as it was.
    const longer = historyWith(
      live.history("example.com"),
      historyEntry(Date.parse("2026-11-02T10:00:00Z"), 2, 1, 0, 5, 1, 2, 7),
    );
    await s.repo.saveDomain(P1, "example.com", CARD);
    await s.repo.saveDomain(P1, "example.com", undefined, longer);
    const later = (await reopen(s).loadProject(P1)).store;
    expect(later.history("example.com")).toEqual(longer);
    expect(later.card("example.com")).toEqual(CARD);
    expect(s.logs).toEqual([]);
  });

  it("a domain without rows loses its key", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    live.recordCheck("example.com", Date.parse("2026-11-01T10:00:00Z"));
    await s.repo.saveRows(P1, [a], []);
    await s.repo.saveDomain(
      P1,
      "example.com",
      CARD,
      live.history("example.com"),
      SAVED_SCAN,
    );
    live.remove(["a.example.com"]);
    await s.repo.saveRows(P1, [], ["a.example.com"]);
    expect(s.db.rows("hosts")).toEqual([]);
    expect(s.db.rows("domains")).toEqual([]);
    const { store } = await reopen(s).loadProject(P1);
    expect(store.all()).toEqual([]);
    expect(store.card("example.com")).toBeUndefined();
    expect(store.history("example.com")).toEqual(DOMAIN_HISTORY_EMPTY);
    expect(await s.repo.savedScan(P1, "example.com")).toBeUndefined();
  });

  it("a domain that keeps a row keeps its card, also when a removal and a new row come in one save", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    const b = apply(live, "example.com", plainCheck("b.example.com"));
    await s.repo.saveRows(P1, [a, b], []);
    await s.repo.saveDomain(P1, "example.com", CARD);
    await s.repo.saveRows(P1, [], ["a.example.com"]);
    expect(s.db.rows("domains")).toHaveLength(1);
    const c = apply(live, "example.com", plainCheck("c.example.com"));
    await s.repo.saveRows(P1, [c], ["b.example.com"]);
    expect(s.db.rows("domains")).toHaveLength(1);
    expect((await reopen(s).loadProject(P1)).store.card("example.com")).toEqual(
      CARD,
    );
  });

  it("a domain whose last host moved to another domain loses its card", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    await s.repo.saveRows(P1, [a], []);
    await s.repo.saveDomain(P1, "example.com", CARD);
    await s.repo.saveDomain(P1, "example.org", CARD);
    await s.repo.saveRows(P1, [{ ...a, domain: "a.example.com" }], []);
    expect(s.db.rows("domains").map((r) => r["domain"])).toEqual([
      "example.org",
    ]);
  });

  it("a removal in one project leaves the card of the same domain in another", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    await s.repo.saveRows(P1, [a], []);
    await s.repo.saveRows(P2, [a], []);
    await s.repo.saveDomain(P1, "example.com", CARD);
    await s.repo.saveDomain(P2, "example.com", CARD);
    await s.repo.saveRows(P1, [], ["a.example.com"]);
    expect(s.db.rows("domains").map((r) => r["project_id"])).toEqual([P2]);
  });

  it("loads every domain key", async () => {
    const s = await setup();
    const before = new ResultStore();
    apply(before, "example.com", plainCheck("a.example.com"));
    apply(before, "example.org", plainCheck("x.example.org"));
    await s.repo.saveRows(P1, before.all(), []);
    await s.repo.setSetting("unrelated", "x");
    const written = s.db.written.length;
    const { store } = await reopen(s).loadProject(P1);
    expect(new Set(store.all())).toEqual(new Set(before.all()));
    expect(store.domains()).toEqual(["example.com", "example.org"]);
    expect(s.db.written.length, "a load writes nothing").toBe(written);
    expect(s.logs).toEqual([]);
  });

  it("saved results that could not be read are kept aside", async () => {
    // Caido: a row that does not read is skipped and logged, and stays in the table untouched until its host is saved
    // again; the rows next to it load.
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    await s.repo.saveRows(P1, [a], []);
    const newer = '{"v":4,"host":"b.example.com"}';
    s.db.sync
      .prepare(
        "INSERT INTO hosts (project_id, host, domain, row_json) VALUES (?, 'b.example.com', 'example.com', ?)",
      )
      .run(P1, newer);
    s.db.sync
      .prepare(
        "INSERT INTO hosts (project_id, host, domain, row_json) VALUES (?, 'c.example.com', 'example.com', ?)",
      )
      .run(P1, rowToJson(a));
    const { store } = await reopen(s).loadProject(P1);
    expect(store.all()).toEqual([a]);
    expect(s.logs).toEqual([
      "Hirdman Radar: skipped 2 saved rows that could not be read",
    ]);
    expect(s.db.rows("hosts").map((r) => r["row_json"])).toContain(newer);
    const b = apply(store, "example.com", plainCheck("b.example.com"));
    await s.repo.saveRows(P1, [b], []);
    expect(s.db.rows("hosts").map((r) => r["row_json"])).not.toContain(newer);
  });

  it("a clean load keeps no copy", async () => {
    const s = await setup();
    const live = new ResultStore();
    await s.repo.saveRows(
      P1,
      [apply(live, "example.com", plainCheck("a.example.com"))],
      [],
    );
    const written = s.db.written.length;
    await reopen(s).loadProject(P1);
    expect(s.db.written.length).toBe(written);
    expect(s.logs).toEqual([]);
  });

  it("an empty project starts empty", async () => {
    const s = await setup();
    const { store } = await s.repo.loadProject(P1);
    expect(store.all()).toEqual([]);
    expect(store.cards().size).toBe(0);
    expect(store.histories().size).toBe(0);
    expect(s.logs).toEqual([]);
  });

  it("a job that finishes before the load keeps its rows and the saved ones join them", async () => {
    // Caido loads a project before any of its jobs start. What a job saves is one row per host, so a newer row of one
    // host never takes the saved rows of the others with it.
    const s = await setup();
    const before = new ResultStore();
    apply(before, "example.com", plainCheck("a.example.com"));
    before.found("example.com", ["b.example.com"]);
    apply(before, "example.org", plainCheck("x.example.org"));
    await s.repo.saveRows(P1, before.all(), []);
    const job = new ResultStore();
    const newer = apply(
      job,
      "example.com",
      plainCheck("a.example.com", 9),
      60_000,
    );
    await s.repo.saveRows(P1, [newer], []);
    const { store } = await reopen(s).loadProject(P1);
    expect(store.host("a.example.com")?.work).toBe(9);
    expect(store.host("b.example.com")).toBeDefined();
    expect(store.host("x.example.org")).toEqual(before.host("x.example.org"));
  });

  it("a saved row whose host moved to another domain meanwhile is saved without it", async () => {
    const s = await setup();
    const live = new ResultStore();
    apply(live, "example.com", plainCheck("a.example.com"));
    apply(live, "example.com", plainCheck("b.example.com"));
    await s.repo.saveRows(P1, live.all(), []);
    // An import brings the host under a domain of its own: the store moves it there.
    live.merge([
      {
        ...live.host("a.example.com")!,
        domain: "a.example.com",
        checkedAt: 60_000,
      },
    ]);
    const moved = live.host("a.example.com")!;
    expect(moved.domain).toBe("a.example.com");
    await s.repo.saveRows(P1, [moved], []);
    const hosts = s.db.rows("hosts");
    expect(hosts.filter((r) => r["host"] === "a.example.com")).toEqual([
      expect.objectContaining({ domain: "a.example.com" }),
    ]);
    const { store } = await reopen(s).loadProject(P1);
    expect(store.host("a.example.com")?.domain).toBe("a.example.com");
    expect(store.domain("example.com").map((r) => r.host)).toEqual([
      "b.example.com",
    ]);
  });

  it("a load that fails is reported unblocks and never overwrites what it did not read", async () => {
    const s = await setup();
    const saved = new ResultStore();
    apply(saved, "example.com", plainCheck("a.example.com"));
    apply(saved, "example.com", plainCheck("b.example.com"));
    await s.repo.saveRows(P1, saved.all(), []);
    const kept = s.db.rows("hosts");
    // The load's read fails once; listing the saved hosts afterwards works.
    let failures = 1;
    s.db.failReadWhen = (sql) =>
      sql.includes("row_json") && failures-- > 0
        ? new Error("Caido broke")
        : undefined;
    const repo = reopen(s);
    const loaded = await repo.loadProject(P1);
    expect(
      loaded.loadFailed,
      "a failed load does not leave the plugin waiting",
    ).toBe(true);
    expect(loaded.store.all()).toEqual([]);
    expect(s.logs).toEqual([
      "Hirdman Radar: saved results could not be loaded",
    ]);
    expect((s.causes[0] as Error).message).toBe("Caido broke");
    const saves = new SaveScheduler(repo, s.clock);
    const live = loaded.store;
    const a = apply(live, "example.com", plainCheck("a.example.com", 9));
    const fresh = apply(
      live,
      "new.example.org",
      plainCheck("a.new.example.org"),
    );
    saves.rowsChanged(P1, [a, fresh], []);
    await saves.flush();
    expect(s.db.rows("hosts")).toEqual([
      ...kept,
      {
        project_id: P1,
        host: "a.new.example.org",
        domain: "new.example.org",
        row_json: rowToJson(fresh),
      },
    ]);
    expect(saves.savingFails(P1)).toBe(true);
    expect(s.logs[1]).toBe("Hirdman Radar: results could not be saved");
    const reads = s.db.reads;
    await saves.flush();
    await saves.flush();
    expect(s.db.reads, "a refused host is not read again on every save").toBe(
      reads,
    );
    expect(s.db.rows("hosts").slice(0, 2)).toEqual(kept);
  });

  it("after a failed load without a list of keys nothing is written", async () => {
    const s = await setup();
    const saved = new ResultStore();
    await s.repo.saveRows(
      P1,
      [apply(saved, "example.com", plainCheck("a.example.com"))],
      [],
    );
    await s.repo.saveDomain(P1, "example.com", CARD);
    const hosts = s.db.rows("hosts");
    const domains = s.db.rows("domains");
    s.db.failReadWhen = () => new Error("Caido broke");
    const repo = reopen(s);
    const { store, loadFailed } = await repo.loadProject(P1);
    expect(loadFailed).toBe(true);
    s.db.failReadWhen = undefined;
    const saves = new SaveScheduler(repo, s.clock);
    saves.rowsChanged(
      P1,
      [apply(store, "new.example.org", plainCheck("a.new.example.org"))],
      [],
    );
    await saves.flush();
    await expect(repo.saveDomain(P1, "new.example.org", CARD)).rejects.toThrow(
      /could not be loaded/,
    );
    expect(s.db.rows("hosts")).toEqual(hosts);
    expect(s.db.rows("domains")).toEqual(domains);
    expect(saves.savingFails(P1)).toBe(true);
    // Another project is not held back.
    await repo.saveRows(
      P2,
      [apply(store, "example.org", plainCheck("x.example.org"))],
      [],
    );
    expect(s.db.rows("hosts")).toHaveLength(2);
  });

  it("a recheck after a load that failed keeps the saved triage and note", async () => {
    const s = await setup();
    const before = new ResultStore();
    apply(before, "example.com", plainCheck("a.example.com"));
    before.triage(["a.example.com"], () => triage("DONE", "Checked by hand."));
    await s.repo.saveRows(P1, before.all(), []);
    let failures = 1;
    s.db.failReadWhen = (sql) =>
      sql.includes("row_json") && failures-- > 0
        ? new Error("database is locked")
        : undefined;
    const repo = reopen(s);
    const { store } = await repo.loadProject(P1);
    const saves = new SaveScheduler(repo, s.clock);
    saves.rowsChanged(
      P1,
      [apply(store, "example.com", plainCheck("a.example.com", 9), 60_000)],
      [],
    );
    await saves.flush();
    const again = (await reopen(s).loadProject(P1)).store;
    expect(again.host("a.example.com")?.triage).toEqual(
      triage("DONE", "Checked by hand."),
    );
  });

  it("after a failed load the card of a saved domain is not overwritten, that of a new one is saved", async () => {
    const s = await setup();
    await s.repo.saveDomain(P1, "example.com", CARD);
    let failures = 1;
    s.db.failReadWhen = (sql) =>
      sql.includes("row_json") && failures-- > 0
        ? new Error("Caido broke")
        : undefined;
    const repo = reopen(s);
    await repo.loadProject(P1);
    const other = domainCard({ emails: 1 });
    await expect(repo.saveDomain(P1, "example.com", other)).rejects.toThrow(
      "the saved results of example.com could not be loaded, so they are not overwritten",
    );
    await repo.saveDomain(P1, "new.example.org", other);
    const { store } = await reopen(s).loadProject(P1);
    expect(store.card("example.com")).toEqual(CARD);
    expect(store.card("new.example.org")).toEqual(other);
  });

  it("a later load that works releases the hold, and the project saves normally again", async () => {
    // Caido: the database is locked at start-up, and a switch back to the project loads it fine.
    const s = await setup();
    const before = new ResultStore();
    apply(before, "example.com", plainCheck("a.example.com"));
    await s.repo.saveRows(P1, before.all(), []);
    await s.repo.saveDomain(P1, "example.com", CARD);
    let failures = 1;
    s.db.failReadWhen = (sql) =>
      sql.includes("row_json") && failures-- > 0
        ? new Error("database is locked")
        : undefined;
    const repo = reopen(s);
    expect((await repo.loadProject(P1)).loadFailed).toBe(true);
    const good = await repo.loadProject(P1);
    expect(good.loadFailed).toBe(false);
    const live = good.store;
    expect(live.host("a.example.com")).toBeDefined();
    live.triage(["a.example.com"], () => triage("DONE", "Checked by hand."));
    await repo.saveRows(P1, [live.host("a.example.com")!], []);
    const other = domainCard({ emails: 1 });
    await repo.saveDomain(P1, "example.com", other);
    const again = (await reopen(s).loadProject(P1)).store;
    expect(again.host("a.example.com")?.triage).toEqual(
      triage("DONE", "Checked by hand."),
    );
    expect(again.card("example.com")).toEqual(other);
  });

  it("a load that lifts a hold reads after the write that runs, and a later stale write is refused", async () => {
    const s = await setup();
    const before = new ResultStore();
    apply(before, "example.com", plainCheck("a.example.com"));
    await s.repo.saveRows(P1, before.all(), []);
    let failures = 1;
    s.db.failReadWhen = (sql) =>
      sql.includes("row_json") && failures-- > 0
        ? new Error("database is locked")
        : undefined;
    const repo = reopen(s);
    const held = await repo.loadProject(P1);
    expect(held.loadFailed).toBe(true);
    const epoch = repo.holdEpoch(P1);
    const row = apply(
      held.store,
      "new.example.org",
      plainCheck("a.new.example.org"),
    );
    const first = repo.saveRows(P1, [row], [], epoch);
    const loading = repo.loadProject(P1);
    const late = repo.saveRows(P1, [row], ["a.example.com"], epoch);
    await first;
    const good = await loading;
    expect(
      good.store.host("a.new.example.org"),
      "the write that ran first",
    ).toBeDefined();
    await expect(late).rejects.toThrow(StaleBatch);
    expect(repo.isHeld(P1)).toBe(false);
    expect(repo.holdEpoch(P1)).toBe(epoch + 1);
    expect(
      (await reopen(s).loadProject(P1)).store.host("a.example.com"),
      "the stale removal is not written",
    ).toBeDefined();
  });

  it("a held project writes a new host once, however often it is flushed", async () => {
    const s = await setup();
    const saved = new ResultStore();
    await s.repo.saveRows(
      P1,
      [apply(saved, "example.com", plainCheck("a.example.com"))],
      [],
    );
    let failures = 1;
    s.db.failReadWhen = (sql) =>
      sql.includes("row_json") && failures-- > 0
        ? new Error("Caido broke")
        : undefined;
    const repo = reopen(s);
    const { store } = await repo.loadProject(P1);
    const saves = new SaveScheduler(repo, s.clock);
    saves.rowsChanged(
      P1,
      [
        apply(store, "example.com", plainCheck("a.example.com", 9)),
        apply(store, "new.example.org", plainCheck("a.new.example.org")),
      ],
      [],
    );
    const scripts = s.db.written.length;
    await saves.flush();
    await saves.flush();
    await saves.flush();
    await s.clock.advance(RETRY_MS);
    const writes = s.db.written
      .slice(scripts)
      .filter((sql) => sql.includes("a.new.example.org"));
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toContain("'a.example.com'");
    expect(saves.savingFails(P1)).toBe(true);
    expect(s.logs).toEqual([
      "Hirdman Radar: saved results could not be loaded",
      "Hirdman Radar: results could not be saved",
    ]);
  });

  it("a load that works returns loadFailed false", async () => {
    const s = await setup();
    expect((await s.repo.loadProject(P1)).loadFailed).toBe(false);
  });

  // not ported: afterAFailedLoadADomainWithOnlyItsOldKeyIsNotWrittenEither, the 0.2 key of a domain is Burp's project file
  // not ported: afterAFailedLoadTheKeyOf01HoldsBackEveryDomain, the single 0.1 key is Burp's project file
  // not ported: aStoreListenerThatThrowsOnTheLoadedRowsDoesNotLeaveThePluginLoading, the loaded store has no listeners yet
  // not ported: aStoreListenerThatThrowsAnErrorOnTheLoadedRowsDoesNotLeaveThePluginLoading, as above (no listeners yet)

  it("the cards and histories of domains that could not be read are skipped and logged", async () => {
    const s = await setup();
    s.db.sync.exec(
      `INSERT INTO domains (project_id, domain, card_json, history_json) VALUES ('${P1}', 'example.com', '{broken', '[1]')`,
    );
    s.db.sync.exec(
      `INSERT INTO domains (project_id, domain, card_json, history_json) VALUES ('${P1}', 'example.org', NULL, 'x')`,
    );
    const { store } = await s.repo.loadProject(P1);
    expect(store.card("example.com")).toBeUndefined();
    expect(store.history("example.com")).toEqual(DOMAIN_HISTORY_EMPTY);
    expect(store.history("example.org")).toEqual(DOMAIN_HISTORY_EMPTY);
    expect(s.logs).toEqual([
      "Hirdman Radar: skipped the saved card or history of 2 domains that could not be read",
    ]);
  });

  it("rows past the row limit are not loaded and the cut is logged", async () => {
    const s = await setup();
    const row = rowToJson(
      apply(new ResultStore(), "example.com", plainCheck("a.example.com")),
    );
    const values: string[] = [];
    for (let i = 0; i <= MAX_ROWS; i++) {
      const host = `h${i}.example.com`;
      values.push(
        `('${P1}', '${host}', 'example.com', '${row.replace("a.example.com", host)}')`,
      );
    }
    s.db.sync.exec(
      `INSERT INTO hosts (project_id, host, domain, row_json) VALUES ${values.join(",")}`,
    );
    const { store } = await s.repo.loadProject(P1);
    expect(store.all()).toHaveLength(MAX_ROWS);
    expect(store.host(`h${MAX_ROWS}.example.com`)).toBeUndefined();
    expect(s.logs).toEqual([
      `Hirdman Radar: the project holds more saved rows than the plugin loads (${MAX_ROWS}), the rest were left out`,
    ]);
  });

  // not ported: domainsAreSavedInTheFormatOf03UnderItsOwnPrefix, Burp's per-domain key prefix; a host is one table row here
  // not ported: aBlockWhoseHeaderNamesAnotherDomainGivesNoCardAndNoHistory, the domain is the key column, there is no header domain
  // not ported: domainKeysOf02AreMovedOnceAndThenDeleted, the move of Burp's 0.2 project keys
  // not ported: theKeyOf01StaysUntilEveryDomainIsWritten, the move of Burp's 0.1 project key
  // not ported: aKeyOf02GoesOnceItsOwnDomainIsWrittenWhateverHappensToOthers, the move of Burp's 0.2 project keys
  // not ported: aBlockOf02ThatIsNotCleanIsKeptAsideUnderItsOldNameAndTheRestMoves, Burp's copy set aside under an old key
  // not ported: anOldBlockOfAnyKindAndSizeIsMovedAsideWhole, Burp's copy set aside under an old key
  // not ported: anOldBlockBurpWillNotCopyAsideStaysInPlace, Burp's copy set aside under an old key
  // not ported: aSavedRowOf02ReadAfterTheNewBlockWins, the move of Burp's 0.2 project keys
  // not ported: theMoveLeavesOtherKeysAlone, the move of Burp's old project keys
  // not ported: eachDomainIsSavedUnderItsOwnKey, Burp's per-domain keys; per-host rows are pinned by "a saved row reloads equal"
  // not ported: theOldSingleKeyIsMovedToOneKeyPerDomain, the move of Burp's 0.1 project key
  // not ported: theOldKeyStaysWhenTheMoveFails, the move of Burp's 0.1 project key
  // not ported: theOldKeyIsKeptAsideUnderItsOldName, Burp's copy set aside under an old key
  // not ported: bigUnreadableDataIsNotCopied, no copy is set aside: an unreadable row stays in its own table row
  // not ported: anOldKeyBurpWillNotDeleteIsLoggedAndTriedOnTheNextTick, the delete of Burp's old project keys
  // not ported: theMovedDomainsAreMarkedBeforeSavingIsAllowed, the move of Burp's old project keys
  // not ported: aLoadThatFinishesOnceUnloadHasBegunStartsNothing, Caido has no unload event and no load thread
  // not ported: unloadDuringTheLoadSavesNothingHalfReadAndStopsTheLoader, Caido has no unload event and no load thread
  // not ported: unloadWaitsForALoadAboutToFinishAndSavesTheMergedRows, Caido has no unload event and no load thread
  // not ported: theStoreIsLoadingFromTheStartOfABackgroundLoad, the load is awaited, there is no load thread
  // not ported: (FormatGoldenTest) projectBlockOf02IsMovedIntoTheSampleRows, the move of Burp's 0.2 project key; its read is ported with the core codec

  // --- atomicity: saveRows is one transaction ---

  it("saveRows writes every row and removal of a batch or none of them", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    const old = apply(live, "example.com", plainCheck("old.example.com"));
    await s.repo.saveRows(P1, [a, old], []);
    const before = s.db.rows("hosts");
    // SQLite aborts only the failing statement and keeps the transaction open: the hardest case to undo.
    s.db.sync.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON hosts WHEN NEW.host = 'boom.example.com' BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    const a2 = apply(
      live,
      "example.com",
      plainCheck("a.example.com", 9),
      60_000,
    );
    const boom = apply(live, "example.com", plainCheck("boom.example.com"));
    const c = apply(live, "example.com", plainCheck("c.example.com"));
    await expect(
      s.repo.saveRows(P1, [a2, boom, c], ["old.example.com"]),
    ).rejects.toThrow("boom");
    expect(s.db.rows("hosts")).toEqual(before);
    expect(s.db.sync.isTransaction, "no transaction is left open").toBe(false);
    s.db.sync.exec("DROP TRIGGER boom");
    await s.repo.saveRows(P1, [a2, boom, c], ["old.example.com"]);
    expect((await reopen(s).loadProject(P1)).store.all()).toEqual([
      a2,
      boom,
      c,
    ]);
  });

  it("a failed batch leaves no transaction open on any connection of a pool", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hirdman-radar-pool-"));
    try {
      const path = join(dir, "plugin.db");
      const connections = [1, 2, 3].map(() => new NodeDb({ path }));
      for (const c of connections) c.sync.exec("PRAGMA journal_mode = WAL");
      const pool = new NodePool(connections);
      await migrate(pool);
      const repo = new Repo(pool, { clock: new TestClock(NOW), log: () => {} });
      const live = new ResultStore();
      const a = apply(live, "example.com", plainCheck("a.example.com"));
      await repo.saveRows(P1, [a], []);
      connections[0]!.sync.exec(
        "CREATE TRIGGER boom BEFORE INSERT ON hosts WHEN NEW.host = 'boom.example.com' BEGIN SELECT RAISE(ABORT, 'boom'); END",
      );
      const boom = apply(live, "example.com", plainCheck("boom.example.com"));
      await expect(repo.saveRows(P1, [boom], [])).rejects.toThrow("boom");
      for (const c of connections) {
        expect(c.sync.isTransaction).toBe(false);
      }
      connections[0]!.sync.exec("DROP TRIGGER boom");
      // A write lock left behind would make every later write fail as busy.
      const b = apply(live, "example.com", plainCheck("b.example.com"));
      for (let i = 0; i < connections.length; i++) {
        await repo.saveRows(P1, [b], []);
        await repo.setSetting("x", i);
      }
      expect((await repo.loadProject(P1)).store.all()).toEqual([a, b]);
      for (const c of connections) c.sync.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a row with a quote, a line break or any Unicode is saved as it is", async () => {
    const s = await setup();
    const live = new ResultStore();
    const a = apply(live, "example.com", richCheck("a.example.com"));
    live.triage(["a.example.com"], () =>
      triage("DONE", "it's 'done';\n-- not a comment\u2028Пример \u{1F600}"),
    );
    const row = live.host("a.example.com")!;
    expect(row).not.toEqual(a);
    await s.repo.saveRows(P1, [row], []);
    expect((await reopen(s).loadProject(P1)).store.all()).toEqual([row]);
  });
});
