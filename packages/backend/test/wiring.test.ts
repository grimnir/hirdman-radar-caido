/* eslint-disable compat/compat -- tests run in Node */
import type { Finding } from "caido:utils";
import {
  exportJson,
  hostResult,
  type HostResult,
  JobRunner,
  OFF_FOR_PROJECT,
  pendingText,
  PRIVATE_HINT,
  SCOPE_REQUESTS_LEFT_OUT,
} from "core";
import type {
  JobsDto,
  PendingDto,
  ProjectDto,
  RadarApi,
  RowsDelta,
} from "shared";
import { afterEach, describe, expect, it } from "vitest";

import { NOT_WIRED } from "../src/services/api";
import { NO_PROJECT, PROJECT_UNREAD } from "../src/services/plugin";
import {
  IMPORT_PROJECT_CHANGED,
  PROJECT_CHANGED,
} from "../src/services/radar-service";
import { type RadarService, startRadar } from "../src/services/radar-service";
import { Repo } from "../src/storage/repo";
import { migrate } from "../src/storage/schema";

import type { Answer } from "./fakes/fake-requests";
import { FakeSdk, type Gate, gate, json, START } from "./fakes/fake-sdk";
import { FakeTrafficSdk } from "./fakes/fake-traffic-sdk";
import { NodeDb } from "./fakes/node-db";

// Ports the cases of Java HirdmanRadarWiringTest that are not Burp plumbing, and pins the wiring of the backend services.
// not ported: professionalRegistersEveryPartAndThePassiveCheck: Burp's registrations; "every RadarApi method is wired" checks the RPC.
// not ported: communityLeavesOutTheScannerAndIssues: Caido has no editions.
// not ported: theLoginPageViewerMakesBurpsReadOnlyEditorsOnceInEveryEdition: Swing editors; the page shows loginExchange.
// not ported: oneSchedulerThreadServesEveryTimerAndEndsWithUnload: threads; the one /meta scheduler has its own test.
// not ported: afterUnloadNoThreadOfThePluginIsLeft: QuickJS has no threads of the plugin's own.
// not ported: theMenuBarMenuAndTheHotkeysComeAndGoWithThePluginInEveryEdition: Burp's menu bar; Caido's commands are the frontend's.
// not ported: theFirstCopyClaimsTheProjectUntilUnload: Caido loads one copy of a plugin id.
// not ported: aSecondCopyWarnsAndLeavesTrafficChecksAndAutomaticIssuesToTheFirst: Caido loads one copy of a plugin id.
// not ported: aBackedOffCopyReadsNoResponsesButStillDropsCredentialedRadarCalls: no second copy; credentials are the guard's.
// not ported: aLoadThatFailsGivesTheProjectBack: no copy claim to give back.
// not ported: onlyProfessionalHasTheScanner: Caido has no editions.
// not ported: HirdmanRadarTest.theExtensionNameSaysWhatItDoes: the plugin's name is in caido.config.ts.
// not ported: HirdmanRadarTest.everyUnloadStepRunsWhenOneFails: Caido's backend has no unload event to run steps from.
// not ported: HirdmanRadarTest.unloadStepsShareOneBudget: no unload budget without an unload event.

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STEALER = "Host found in infostealer logs";

/** Lets every queued promise and database call run; time does not move. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Moves the clock in steps, letting the work woken at each step run. */
async function advance(fake: FakeSdk, ms: number, step = 250): Promise<void> {
  for (let done = 0; done < ms; done += step) {
    await fake.clock.advance(Math.min(step, ms - done));
    await settle();
  }
}

function checked(host: string, stealer = 3): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status: "CHECKED",
    stealer,
    checkedAt: START - 60_000,
  });
}

/** A check the server could not make: the host is checked again later. */
function failedCheck(seq: number, host: string): unknown {
  return {
    seq,
    event: "subdomain_check",
    data: { domain: host, hc_checked: false, findings: [] },
  };
}

/** A check event of the server, with one infostealer finding. */
function checkEvent(seq: number, host: string, root: boolean): unknown {
  return {
    seq,
    event: root ? "domain_check" : "subdomain_check",
    data: {
      domain: host,
      hc_corp_found: 0,
      hc_origin_found: 0,
      db_email_count: 0,
      db_url_count: 0,
      stealer_count: 3,
      hc_checked: true,
      findings: [
        {
          kind: "stealer_logs",
          severity: "high",
          confidence: "tentative",
          name: STEALER,
          detail: "<p>3 records</p>",
          background: "<p>b</p>",
          remediation: "<p>r</p>",
        },
      ],
    },
  };
}

function page(events: unknown[], next: number, done: boolean): Answer {
  return json({ events, next, done });
}

interface World {
  readonly fake: FakeSdk;
  readonly radar: RadarService;
  /** A repo over the same database, for asserts. */
  readonly repo: Repo;
}

/** A migrated database, filled by `seed` as an earlier session left it. */
async function database(
  seed: (repo: Repo) => Promise<void> = () => Promise.resolve(),
): Promise<NodeDb> {
  const db = new NodeDb();
  await migrate(db);
  await seed(
    new Repo(db, {
      clock: { now: () => START, sleep: () => Promise.resolve() },
      log: () => undefined,
    }),
  );
  return db;
}

async function world(
  o: {
    current?: string | undefined;
    db?: NodeDb;
    names?: Record<string, string>;
    /** Changes the fake before the plugin starts. */
    before?: (fake: FakeSdk) => void;
    /** Counts the wakes of Caido's runtime instead of starting timers. */
    wake?: () => void;
  } = {},
): Promise<World> {
  const fake = new FakeSdk(
    "current" in o ? o.current : A,
    o.db ?? (await database()),
  );
  for (const [id, name] of Object.entries(o.names ?? {})) {
    fake.names.set(id, name);
  }
  o.before?.(fake);
  const radar = startRadar(fake.backend(), {
    clock: fake.clock,
    ...(o.wake === undefined ? {} : { wake: o.wake }),
  });
  await radar.started;
  await settle();
  const repo = new Repo(fake.db, {
    clock: fake.clock,
    log: () => undefined,
  });
  return { fake, radar, repo };
}

/** The hosts saved for a project. */
function savedHosts(db: NodeDb, projectId: string): string[] {
  return db
    .rows("hosts")
    .filter((r) => r["project_id"] === projectId)
    .map((r) => String(r["host"]))
    .sort();
}

async function rejects(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error("expected a rejection");
}

const worlds: World[] = [];

afterEach(() => {
  const all = worlds.splice(0);
  for (const w of all) w.radar.close();
  FakeSdk.restore();
  // Every request any test made through Caido was neither kept in HTTP History nor shown to other plugins.
  for (const w of all) {
    for (const call of w.fake.requests.calls) {
      expect(call.options).toEqual({ save: false, plugins: false });
    }
  }
});

async function started(o: Parameters<typeof world>[0] = {}): Promise<World> {
  const w = await world(o);
  worlds.push(w);
  return w;
}

/**
 * A, open, and B, Private, both with scope s1 holding a1 and b1, and the traffic check on. Caido's project changes in
 * these tests come with no event, as in caido-cli 0.59.
 */
async function silentSwitchWorld(): Promise<World> {
  const db = await database(async (repo) => {
    await repo.setProjectState(A, { scopeId: "s1" });
    await repo.setProjectState(B, { private: true, scopeId: "s1" });
  });
  const w = await started({ db });
  w.fake.scopes.set("s1", new Set(["a1.example.com", "b1.example.com"]));
  await w.fake.call("setOptions", { watchTraffic: true });
  return w;
}

/** A response of the project's traffic, through the proxy. */
function deliverTo(fake: FakeSdk, projectId: string, host: string): void {
  const p = new FakeTrafficSdk(projectId).pair({
    host,
    contentType: "text/html",
  });
  fake.deliver(p.request, p.response);
}

/** The bodies of the jobs sent to the radar server. */
function jobPosts(fake: FakeSdk): string[] {
  return fake.server.sent
    .filter((s) => s.method === "POST" && s.path === "/api/v1/jobs")
    .map((s) => s.body ?? "");
}

/** The saved row of a host, as the database holds it. */
function savedRow(db: NodeDb, projectId: string, host: string): unknown {
  const r = db
    .rows("hosts")
    .find((x) => x["project_id"] === projectId && x["host"] === host);
  return r === undefined ? undefined : JSON.parse(String(r["row_json"]));
}

describe("backend wiring", () => {
  it("load sends only meta and the deletes of jobs left running, and keeps rows saved before reload", async () => {
    const rows = [checked("a.example.com"), checked("b.example.com", 0)];
    const db = await database(async (repo) => {
      await repo.saveRows(A, rows, []);
      await repo.setProjectState(A, { runningServerJobs: ["abc"] });
    });
    const w = await started({ db });
    expect(w.fake.server.log().sort()).toEqual([
      "DELETE /api/v1/jobs/abc",
      "GET /api/v1/meta",
    ]);
    expect((await w.repo.projectState(A)).runningServerJobs).toEqual([]);
    const snap = await w.fake.call("snapshot");
    expect(snap.rows.map((r) => r.result.host).sort()).toEqual([
      "a.example.com",
      "b.example.com",
    ]);
    expect(snap.pluginVersion).toBe("0.3.0");
    // Nothing more goes out while nothing is asked for.
    await advance(w.fake, 60_000, 1000);
    expect(w.fake.server.log()).toHaveLength(2);

    // The same database with the project Private: nothing is sent, and the jobs stay listed for a later load.
    const privateDb = await database(async (repo) => {
      await repo.saveRows(A, rows, []);
      await repo.setProjectState(A, {
        private: true,
        runningServerJobs: ["abc"],
      });
    });
    const p = await started({ db: privateDb });
    await advance(p.fake, 60_000, 1000);
    expect(p.fake.server.log()).toEqual([]);
    expect((await p.repo.projectState(A)).runningServerJobs).toEqual(["abc"]);
    const shown = await p.fake.call("snapshot");
    expect(shown.rows).toHaveLength(2);
    expect(shown.project.private).toBe(true);
    expect(shown.meta.line).toEqual(OFF_FOR_PROJECT);
  });

  it("project switch mid-job keeps rows and findings in the job's project", async () => {
    const w = await started({ names: { [A]: "Client A", [B]: "Client B" } });
    const polls: Gate<Answer>[] = [];
    w.fake.server.poll = () => {
      const g = gate<Answer>();
      polls.push(g);
      return g.promise;
    };
    await w.fake.call("findAndCheck", "example.com", false);
    await settle();
    expect(w.fake.server.log()).toEqual([
      "GET /api/v1/meta",
      "POST /api/v1/jobs",
      "GET /api/v1/jobs/job-1?after=0",
    ]);

    // The user opens B while A's job waits for the server.
    await w.fake.switchProject(B);
    await settle();
    expect(w.fake.sentEvents<ProjectDto>("radar:project").at(-1)).toMatchObject(
      {
        projectId: B,
        projectName: "Client B",
        private: false,
      },
    );
    polls[0]!.open(
      page(
        [
          checkEvent(1, "example.com", true),
          checkEvent(2, "vpn.example.com", false),
        ],
        2,
        false,
      ),
    );
    await settle();
    // Gathered for a second, then planned: A is not open, so the findings wait.
    await advance(w.fake, 1000);
    expect(w.fake.caido.titles()).toEqual([]);
    const pending = w.fake.sentEvents<PendingDto>("radar:pending").at(-1);
    expect(pending?.projects).toEqual([
      { projectId: A, projectName: "Client A", findings: 2, ifInScope: 0 },
    ]);
    const waiting = pending!.projects[0]!;
    expect(pendingText(waiting.findings, waiting.projectName)).toBe(
      "2 findings wait until Client A is open",
    );
    // B's jobs strip shows no job of its own and A's job as one of another project.
    const inB = await w.fake.call("snapshot");
    expect(inB.jobs).toMatchObject({ jobs: [], otherProjectJobs: 1 });
    expect(inB.rows).toEqual([]);
    expect(inB.pending).toEqual(pending);

    // Private in B does not stop A's job: its next poll goes out.
    await w.fake.call("setPrivate", true);
    await advance(w.fake, 1000);
    expect(w.fake.server.log().at(-1)).toBe("GET /api/v1/jobs/job-1?after=2");

    // Back in A the waiting findings are made, in A.
    await w.fake.switchProject(A);
    await settle();
    expect(w.fake.caido.titles()).toEqual([
      `Hirdman Radar: ${STEALER}`,
      `Hirdman Radar: ${STEALER}`,
    ]);
    expect(w.fake.sentEvents<PendingDto>("radar:pending").at(-1)).toEqual({
      projects: [],
    });
    const inA = await w.fake.call("snapshot");
    expect(inA.rows.map((r) => r.result.host).sort()).toEqual([
      "example.com",
      "vpn.example.com",
    ]);
    expect(inA.jobs.jobs).toHaveLength(1);
    // The done line names the domain and counts the sources that did not answer.
    expect(inA.jobs.jobs[0]).toMatchObject({
      kind: "FIND_AND_CHECK",
      domain: "example.com",
      silentSources: 0,
    });
    expect(inA.jobs.otherProjectJobs).toBe(0);

    // Private in A, the job's own project, stops it before its next request; not even a delete goes out.
    await w.fake.call("setPrivate", true);
    const sentBefore = w.fake.server.log().length;
    polls[1]!.open(page([], 2, false));
    await advance(w.fake, 5000);
    expect(w.fake.server.log()).toHaveLength(sentBefore);
    const jobs = w.fake.sentEvents<JobsDto>("radar:jobs").at(-1);
    expect(jobs?.jobs[0]).toMatchObject({
      state: "FAILED",
      status: `Failed: ${JobRunner.OFF_MID_JOB}`,
    });

    // The rows are saved in A, never in B.
    await settle();
    expect(savedHosts(w.fake.db, A)).toEqual([
      "example.com",
      "vpn.example.com",
    ]);
    expect(savedHosts(w.fake.db, B)).toEqual([]);
  });

  it("Private in a project blocks find, check, saved scan, meta, traffic and recheck", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
      await repo.setProjectState(A, { private: true, scopeId: "s1" });
    });
    const w = await started({ db });
    w.fake.scopes.set("s1", new Set(["new.example.com", "a.example.com"]));
    w.fake.caido.traffic("new.example.com", "/");
    await w.fake.call("setOptions", { watchTraffic: true });
    // The domain field says it under the field, as Burp did; the other actions say it as the server line does.
    for (const r of [
      w.fake.call("findAndCheck", "example.com", false),
      w.fake.call("findSubdomains", "example.com", true),
      w.fake.call("showSavedScan", "example.com"),
    ]) {
      expect(await rejects(r)).toBe(PRIVATE_HINT);
    }
    const refusals = [
      w.fake.call("checkHosts", ["a.example.com"], false),
      w.fake.call("checkHosts", ["a.example.com"], true),
      w.fake.call("checkTop", 10, "example.com"),
      w.fake.call("checkInScope"),
    ];
    for (const r of refusals) {
      expect(await rejects(r)).toBe(OFF_FOR_PROJECT.text);
    }
    // Traffic of a new in-scope host: not queued while the project is Private.
    const traffic = new FakeTrafficSdk(A);
    for (let i = 0; i < 3; i++) {
      const p = traffic.pair({
        host: "new.example.com",
        contentType: "text/html",
      });
      w.fake.deliver(p.request, p.response);
    }
    // An hour and more: no /meta, no traffic batch.
    await advance(w.fake, 2 * 3_600_000, 60_000);
    expect(w.fake.server.log()).toEqual([]);
    expect((await w.fake.call("snapshot")).jobs.jobs).toEqual([]);

    // A re-check queued before Private was ticked does not send either.
    const r = await started({});
    r.fake.server.poll = () =>
      page(
        [
          checkEvent(1, "a.example.com", false),
          failedCheck(2, "b.example.com"),
          { seq: 3, event: "done", data: {} },
        ],
        3,
        true,
      );
    await r.fake.call("checkHosts", ["a.example.com", "b.example.com"], false);
    await advance(r.fake, 3000);
    const before = r.fake.server.log();
    expect(before.at(-1)).toBe("GET /api/v1/jobs/job-1?after=0");
    const recheck = r.fake.sentEvents<JobsDto>("radar:jobs").at(-1)?.jobs;
    expect(recheck?.map((j) => j.state)).toEqual(["DONE", "WAITING"]);
    await r.fake.call("setPrivate", true);
    await advance(r.fake, JobRunner.RECHECK_DELAY_MS + 10_000, 5000);
    expect(r.fake.server.log()).toEqual(before);
    expect(
      r.fake
        .sentEvents<JobsDto>("radar:jobs")
        .at(-1)
        ?.jobs.map((j) => j.status),
    ).toContain(`Failed: ${JobRunner.OFF_FOR_PROJECT}`);
  });

  it("running server job ids are saved while a job runs and cleared when it ends", async () => {
    const w = await started();
    const poll = gate<Answer>();
    w.fake.server.poll = () => poll.promise;
    await w.fake.call("checkHosts", ["a.example.com"], false);
    await settle();
    expect((await w.repo.projectState(A)).runningServerJobs).toEqual(["job-1"]);
    poll.open(
      page(
        [
          checkEvent(1, "a.example.com", false),
          { seq: 2, event: "done", data: {} },
        ],
        2,
        true,
      ),
    );
    await settle();
    expect((await w.repo.projectState(A)).runningServerJobs).toEqual([]);

    // A cancelled job: its id stays listed until the delete has settled.
    const hold = gate<Answer>();
    w.fake.server.poll = () => hold.promise;
    await w.fake.call("checkHosts", ["b.example.com"], false);
    await settle();
    expect((await w.repo.projectState(A)).runningServerJobs).toEqual(["job-2"]);
    const job = (await w.fake.call("snapshot")).jobs.jobs.find(
      (j) => j.state === "RUNNING",
    );
    await w.fake.call("cancelJob", job!.id);
    await settle();
    expect(w.fake.server.log()).toContain("DELETE /api/v1/jobs/job-2");
    expect((await w.repo.projectState(A)).runningServerJobs).toEqual([]);
  });

  it("findAndCheck normalises a pasted URL to its domain", async () => {
    const w = await started();
    w.fake.server.poll = () => gate<Answer>().promise;
    await w.fake.call(
      "findAndCheck",
      "  https://user@WWW.Example.com:8443/login?next=1#top ",
      false,
    );
    await w.fake.call("findSubdomains", "*.example.org", false);
    await w.fake.call("showSavedScan", "//example.net/path");
    const jobs = (await w.fake.call("snapshot")).jobs.jobs;
    expect(jobs.map((j) => j.name)).toEqual([
      "Find and check: www.example.com",
      "Find subdomains: example.org",
      "Saved scan: example.net",
    ]);
    expect(await rejects(w.fake.call("findAndCheck", "10.0.0.1", false))).toBe(
      "Enter a domain name like example.com. IP addresses cannot be checked.",
    );
    expect(await rejects(w.fake.call("findAndCheck", " ", false))).toBe(
      "Enter a domain name like example.com. IP addresses cannot be checked.",
    );
    expect(
      await rejects(w.fake.call("findSubdomains", "srv01.corp.local", false)),
    ).toBe("srv01.corp.local is an internal name; the server cannot check it.");
    expect((await w.fake.call("snapshot")).jobs.jobs).toHaveLength(3);
  });

  it("every RadarApi method is wired", async () => {
    const w = await started();
    const calls: { [K in keyof RadarApi]: () => Promise<unknown> } = {
      snapshot: () => w.fake.call("snapshot"),
      findAndCheck: () => w.fake.call("findAndCheck", "x", false),
      findSubdomains: () => w.fake.call("findSubdomains", "x", false),
      showSavedScan: () => w.fake.call("showSavedScan", "x"),
      checkHosts: () => w.fake.call("checkHosts", [], false),
      checkTop: () => w.fake.call("checkTop", 1),
      checkInScope: () => w.fake.call("checkInScope"),
      cancelJob: () => w.fake.call("cancelJob", 0),
      retryJob: () => w.fake.call("retryJob", 0),
      removeFinished: () => w.fake.call("removeFinished"),
      createFindings: () => w.fake.call("createFindings", []),
      triage: () => w.fake.call("triage", []),
      remove: () => w.fake.call("remove", []),
      setPrivate: () => w.fake.call("setPrivate", false),
      setScope: () => w.fake.call("setScope", undefined),
      getOptions: () => w.fake.call("getOptions"),
      setOptions: () => w.fake.call("setOptions", {}),
      exportFile: () => w.fake.call("exportFile", "json"),
      importJson: () => w.fake.call("importJson", "{}"),
      copyText: () => w.fake.call("copyText", "hosts", []),
      diagnostics: () => w.fake.call("diagnostics"),
      loginExchange: () => w.fake.call("loginExchange", "x"),
      hostFacts: () => w.fake.call("hostFacts", "x"),
      checkServer: () => w.fake.call("checkServer"),
      dismissNotice: () => w.fake.call("dismissNotice"),
    };
    for (const [name, call] of Object.entries(calls)) {
      const outcome = await call().then(
        () => "",
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      expect(outcome, name).not.toBe(NOT_WIRED);
    }
  });

  it("savedResultsLoadOnTheirOwnThreadWhichEndsByUnload", async () => {
    // Caido's init is not async: it registers the API at once and the saved results load after it returns.
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepare = db.prepare.bind(db);
    db.prepare = async (sql) => {
      await held;
      return prepare(sql);
    };
    const fake = new FakeSdk(A, db);
    const radar = startRadar(fake.backend(), { clock: fake.clock });
    worlds.push({
      fake,
      radar,
      repo: new Repo(db, { clock: fake.clock, log: () => undefined }),
    });
    expect(fake.registered.size).toBe(25);
    const snap = fake.call("snapshot");
    await settle();
    let shown = false;
    void snap.then(() => {
      shown = true;
    });
    await settle();
    expect(shown, "the snapshot waits for the saved results").toBe(false);
    release();
    expect((await snap).rows.map((r) => r.result.host)).toEqual([
      "a.example.com",
    ]);
  });

  it("unloadStopsWhatInitializeStarted", async () => {
    const w = await started();
    w.radar.close();
    const sent = w.fake.server.log().length;
    await advance(w.fake, 2 * 3_600_000, 60_000);
    expect(w.fake.server.log()).toHaveLength(sent);
    expect(w.fake.logs.filter((l) => l.startsWith("error"))).toEqual([]);
  });

  it("theFirstCopyReadsResponses", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("vpn.example.com")], []);
    });
    const w = await started({ db });
    const traffic = new FakeTrafficSdk(A);
    const p = traffic.pair({
      host: "vpn.example.com",
      path: "/login",
      contentType: "text/html",
      body: '<form><input type="password" name="p"></form>',
    });
    w.fake.deliver(p.request, p.response);
    await advance(w.fake, 1000);
    const row = await w.fake.call("hostFacts", "vpn.example.com");
    expect(row?.result.login?.path).toBe("/login");
    expect(
      w.fake
        .sentEvents<RowsDelta>("radar:rows")
        .some((d) => d.rows.some((r) => r.result.login !== undefined)),
    ).toBe(true);
  });

  it("/meta is asked at start, after a finished job and hourly, never while the current project is Private", async () => {
    const w = await started();
    const metas = (): number =>
      w.fake.server.log().filter((l) => l === "GET /api/v1/meta").length;
    expect(metas()).toBe(1);
    w.fake.server.poll = () =>
      page(
        [
          checkEvent(1, "a.example.com", false),
          { seq: 2, event: "done", data: {} },
        ],
        2,
        true,
      );
    await w.fake.call("checkHosts", ["a.example.com"], false);
    await advance(w.fake, 15_000, 500);
    expect(metas(), "once after the job").toBe(2);
    await advance(w.fake, 3_600_000, 60_000);
    expect(metas(), "once in the hour").toBe(3);
    await w.fake.call("setPrivate", true);
    await advance(w.fake, 3 * 3_600_000, 60_000);
    expect(metas()).toBe(3);
    const meta = (await w.fake.call("snapshot")).meta;
    expect(meta.line).toEqual(OFF_FOR_PROJECT);
  });

  it("a scope change re-asks the scope of every host and a new host asks only for itself", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(
        A,
        [checked("a.example.com"), checked("b.example.com")],
        [],
      );
    });
    const w = await started({ db });
    w.fake.scopes.set("s1", new Set(["a.example.com"]));
    w.fake.scopes.set("s2", new Set(["b.example.com"]));
    const scopes = (
      rows: readonly { result: HostResult; marks: { inScope?: boolean } }[],
    ) => Object.fromEntries(rows.map((r) => [r.result.host, r.marks.inScope]));
    expect(scopes((await w.fake.call("snapshot")).rows)).toEqual({
      "a.example.com": undefined,
      "b.example.com": undefined,
    });
    await w.fake.call("setScope", "s1");
    await advance(w.fake, 250);
    const first = w.fake.sentEvents<RowsDelta>("radar:rows").at(-1);
    expect(scopes(first!.rows)).toEqual({
      "a.example.com": true,
      "b.example.com": false,
    });
    expect((await w.repo.projectState(A)).scopeId).toBe("s1");
    await w.fake.call("setScope", "s2");
    await advance(w.fake, 250);
    expect(
      scopes(w.fake.sentEvents<RowsDelta>("radar:rows").at(-1)!.rows),
    ).toEqual({
      "a.example.com": false,
      "b.example.com": true,
    });
    // Asked once per host for each scope and each opening of the page, however often the rows are shown.
    await w.fake.call("snapshot");
    await w.fake.call("snapshot");
    expect(w.fake.scopeAsked.get("a.example.com")).toBe(4);
    expect(
      await w.fake.call("importJson", exportOf(["c.example.com"])),
    ).toMatchObject({ kind: "imported", hosts: 1 });
    await advance(w.fake, 250);
    expect(w.fake.scopeAsked.get("c.example.com")).toBe(1);
    expect(w.fake.scopeAsked.get("a.example.com")).toBe(4);
  });

  it("a null scope id from the RPC means no scope", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
    });
    const w = await started({ db });
    w.fake.scopes.set("s1", new Set(["a.example.com"]));
    await w.fake.call("setScope", "s1");
    expect((await w.fake.call("snapshot")).project.scopeId).toBe("s1");
    // Caido carries an undefined argument as null.
    await w.fake.call("setScope", null as never);
    await advance(w.fake, 250);
    const snap = await w.fake.call("snapshot");
    expect("scopeId" in snap.project).toBe(false);
    expect(snap.rows[0]!.marks.inScope).toBeUndefined();
    expect((await w.repo.projectState(A)).scopeId).toBeUndefined();
    expect(
      w.fake.sentEvents<ProjectDto>("radar:project").at(-1),
    ).not.toHaveProperty("scopeId");
    expect(w.fake.scopeIdsSeen.every((id) => id !== null)).toBe(true);
    expect(w.fake.scopeIdsSeen.at(-1)).toBe("s1");
  });

  it("null optional arguments from the RPC are the same as missing ones", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(
        A,
        [checked("a.example.com"), checked("b.example.com")],
        [],
      );
    });
    const w = await started({ db });
    // exportFile: null hosts and domain are the whole table with no domain.
    const all = await w.fake.call(
      "exportFile",
      "csv",
      null as never,
      null as never,
    );
    expect(all.name).toBe("hirdman-radar-results.csv");
    expect(all.text).toContain("a.example.com");
    expect(all.text).toContain("b.example.com");
    const summary = await w.fake.call(
      "exportFile",
      "summary",
      [],
      null as never,
    );
    expect(summary.name).toBe("hirdman-radar-results.md");
    // triage: null status keeps the status, null note keeps the note.
    await w.fake.call("triage", ["a.example.com"], "IN_PROGRESS", "Call.");
    await w.fake.call(
      "triage",
      ["a.example.com"],
      null as never,
      null as never,
    );
    const row = (await w.fake.call("snapshot")).rows.find(
      (r) => r.result.host === "a.example.com",
    )!.result;
    expect(row.triage).toEqual({ status: "IN_PROGRESS", note: "Call." });
    // checkTop: a null domain is every domain (nothing to queue here without a server, but it must not throw on null).
    await expect(
      w.fake.call("checkTop", 1, null as never),
    ).resolves.not.toThrow();
  });

  it("a project whose saved results cannot be loaded says so and loads when it is opened again", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
    });
    db.failReadWhen = (sql) =>
      sql.includes("FROM hosts") ? new Error("database is locked") : undefined;
    const w = await started({ db });
    const first = await w.fake.call("snapshot");
    expect(first.project).toMatchObject({
      loadFailed: true,
      savingFails: true,
    });
    expect(first.rows).toEqual([]);
    db.failReadWhen = undefined;
    await w.fake.switchProject(B);
    await w.fake.switchProject(A);
    await settle();
    const again = await w.fake.call("snapshot");
    expect(again.project).toMatchObject({
      loadFailed: false,
      savingFails: false,
    });
    expect(again.rows.map((r) => r.result.host)).toEqual(["a.example.com"]);
  });

  it("a Private tick that cannot be saved stays in force and says so", async () => {
    const w = await started();
    w.fake.db.failWhen = (sql) =>
      sql.includes("project_state") ? new Error("disk full") : undefined;
    expect(await rejects(w.fake.call("setPrivate", true))).toBe("disk full");
    const snap = await w.fake.call("snapshot");
    expect(snap.project).toMatchObject({
      private: true,
      privateSaveFailed: true,
    });
    expect(
      await rejects(w.fake.call("findAndCheck", "example.com", false)),
    ).toBe(PRIVATE_HINT);
    expect(
      await rejects(w.fake.call("checkHosts", ["a.example.com"], false)),
    ).toBe(OFF_FOR_PROJECT.text);
    expect(w.fake.server.log()).toEqual(["GET /api/v1/meta"]);
  });

  it("the plugin follows Caido's current project when Caido does not tell it of the change", async () => {
    // caido-cli 0.59 registers the backend's project-change handler and never calls it: only getCurrent changes.
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
      await repo.setProjectState(A, { scopeId: "s1" });
      await repo.setProjectState(B, { private: true, scopeId: "s1" });
    });
    const w = await started({ db, names: { [A]: "Alpha", [B]: "Beta" } });
    w.fake.scopes.set("s1", new Set(["new.example.com"]));
    await w.fake.call("setOptions", { watchTraffic: true });
    expect(w.fake.server.log()).toEqual(["GET /api/v1/meta"]);

    w.fake.selectProjectSilently(B);
    // B's traffic right after the switch is never taken for A's.
    const traffic = new FakeTrafficSdk(B);
    for (let i = 0; i < 3; i++) {
      const p = traffic.pair({
        host: "new.example.com",
        contentType: "text/html",
      });
      w.fake.deliver(p.request, p.response);
    }
    // The next call finds B, which is Private: nothing is shown of A and nothing is sent.
    const snap = await w.fake.call("snapshot");
    expect(snap.project).toMatchObject({
      projectId: B,
      projectName: "Beta",
      private: true,
    });
    expect(snap.rows).toEqual([]);
    expect(
      await rejects(w.fake.call("findAndCheck", "example.com", false)),
    ).toBe(PRIVATE_HINT);
    expect(
      await rejects(w.fake.call("checkHosts", ["x.example.com"], false)),
    ).toBe(OFF_FOR_PROJECT.text);
    await advance(w.fake, 2 * 3_600_000, 60_000);
    expect(w.fake.server.log()).toEqual(["GET /api/v1/meta"]);

    // Back to A with no call at all: the clock's tick finds it and tells the page.
    w.fake.selectProjectSilently(A);
    await advance(w.fake, 1000);
    expect(w.fake.sentEvents<ProjectDto>("radar:project").at(-1)).toMatchObject(
      { projectId: A, projectName: "Alpha", private: false },
    );
    expect(
      (await w.fake.call("snapshot")).rows.map((r) => r.result.host),
    ).toEqual(["a.example.com"]);
  });

  it("a host of a project opened while a read of the open project is under way never goes out as the old project's", async () => {
    const w = await silentSwitchWorld();
    // A's traffic starts the batch's 60 s wait half-way between two ticks: it drains at 60.5 s.
    await advance(w.fake, 500);
    deliverTo(w.fake, A, "a1.example.com");
    await advance(w.fake, 59_000);
    // The tick at 60 s reads the open project, A, and its answer is held while the user opens B.
    const held = w.fake.holdNextRead();
    await advance(w.fake, 600, 600);
    w.fake.selectProjectSilently(B);
    deliverTo(w.fake, B, "b1.example.com");
    await settle();
    held.open();
    await settle();
    // Past the drain at 60.5 s, and then some.
    await advance(w.fake, 5500);
    expect(w.fake.scopeAsked.get("b1.example.com")).toBeUndefined();
    expect(jobPosts(w.fake)).toEqual([]);
  });

  it("a traffic batch asks Caido which project is open before it is sent", async () => {
    const w = await silentSwitchWorld();
    await advance(w.fake, 500);
    deliverTo(w.fake, A, "a1.example.com");
    // 60.2 s: the tick at 60 s found A; B opens before the drain at 60.5 s.
    await advance(w.fake, 59_700);
    w.fake.selectProjectSilently(B);
    await advance(w.fake, 5000);
    expect(jobPosts(w.fake)).toEqual([]);
    // The hosts were let go: back in A, traffic shows the host again and it is sent.
    w.fake.selectProjectSilently(A);
    await advance(w.fake, 1000);
    deliverTo(w.fake, A, "a1.example.com");
    await advance(w.fake, 62_000, 1000);
    expect(jobPosts(w.fake)[0]).toBe('{"hosts":["a1.example.com"]}');
  });

  it("an action right after a silent switch waits for a read made after it", async () => {
    const w = await silentSwitchWorld();
    const held = w.fake.holdNextRead();
    await advance(w.fake, 1000, 1000);
    w.fake.selectProjectSilently(B);
    const check = rejects(w.fake.call("checkHosts", ["x.example.com"], false));
    await settle();
    held.open();
    expect(await check).toBe(OFF_FOR_PROJECT.text);
    await advance(w.fake, 5000);
    expect(w.fake.server.log()).toEqual(["GET /api/v1/meta"]);
  });

  it("while Caido cannot say which project is open, nothing is sent or changed", async () => {
    const w = await silentSwitchWorld();
    w.fake.currentFails = true;
    w.fake.selectProjectSilently(B);
    deliverTo(w.fake, B, "a1.example.com");
    expect(
      await rejects(w.fake.call("checkHosts", ["x.example.com"], false)),
    ).toBe(PROJECT_UNREAD);
    expect(await rejects(w.fake.call("setPrivate", false))).toBe(
      PROJECT_UNREAD,
    );
    // Two hours: no traffic batch and no /meta, hourly or otherwise.
    await advance(w.fake, 2 * 3_600_000, 60_000);
    expect(w.fake.scopeAsked.get("a1.example.com")).toBeUndefined();
    expect(w.fake.server.log()).toEqual(["GET /api/v1/meta"]);
    // Caido answers again: B, Private, is followed.
    w.fake.currentFails = false;
    await advance(w.fake, 1000);
    expect(w.fake.sentEvents<ProjectDto>("radar:project").at(-1)).toMatchObject(
      { projectId: B, private: true },
    );
  });

  it("ticking Private still works while Caido cannot say which project is open, for the last known project", async () => {
    const w = await silentSwitchWorld();
    w.fake.currentFails = true;
    await w.fake.call("setPrivate", true);
    expect((await w.repo.projectState(A)).private).toBe(true);
  });

  it("a read of the open project that never answers counts as failed after 5 s", async () => {
    const w = await silentSwitchWorld();
    w.fake.currentHangs = true;
    const check = rejects(w.fake.call("checkHosts", ["x.example.com"], false));
    const snapshot = w.fake.call("snapshot");
    await advance(w.fake, 15_000);
    const outcome = await Promise.race([
      check,
      settle().then(() => "still waiting"),
    ]);
    expect(outcome).toBe(PROJECT_UNREAD);
    expect((await snapshot).project.projectId).toBe(A);
    // Caido answers again: the read under way still times out, and the one after it is answered.
    w.fake.currentHangs = false;
    const again = w.fake.call("checkHosts", ["x.example.com"], false);
    await advance(w.fake, 11_000);
    await again;
    expect(jobPosts(w.fake)[0]).toBe('{"hosts":["x.example.com"]}');
  });

  it("login pages and names in a new project's traffic are not noted on the old project's rows", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("vpn.example.com")], []);
    });
    const w = await started({ db });
    w.fake.selectProjectSilently(B);
    const p = new FakeTrafficSdk(B).pair({
      host: "vpn.example.com",
      path: "/login",
      contentType: "text/html",
      body: '<form><input type="password" name="p"></form><a href="https://new.example.com/">x</a>',
    });
    w.fake.deliver(p.request, p.response);
    await advance(w.fake, 1000);
    w.fake.selectProjectSilently(A);
    await advance(w.fake, 1000);
    const rows = (await w.fake.call("snapshot")).rows.map((r) => r.result);
    expect(rows.map((r) => [r.host, r.login])).toEqual([
      ["vpn.example.com", undefined],
    ]);
    expect(savedHosts(w.fake.db, A)).toEqual(["vpn.example.com"]);
  });

  it("traffic of a Private project, left for the old project while its scope step waits, never lands in or goes out as the old project's", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("vpn.example.com")], []);
      await repo.setProjectState(A, { scopeId: "s1" });
      await repo.setProjectState(B, { private: true, scopeId: "s1" });
    });
    const w = await started({ db });
    w.fake.scopes.set("s1", new Set(["b1.example.com", "vpn.example.com"]));
    await w.fake.call("setOptions", { watchTraffic: true });
    await advance(w.fake, 500);
    // The user opens Private B; the plugin still has A. The read B's first response starts is held, so the scope step
    // queued for it waits while the plugin follows Caido to B and, once the user is back in A, to A again.
    w.fake.selectProjectSilently(B);
    const held = w.fake.holdNextRead();
    const traffic = new FakeTrafficSdk(B);
    const b1 = traffic.pair({
      host: "b1.example.com",
      contentType: "text/html",
    });
    w.fake.deliver(b1.request, b1.response);
    const login = traffic.pair({
      host: "vpn.example.com",
      path: "/login",
      contentType: "text/html",
      body: '<form><input type="password" name="p"></form><a href="https://new.example.com/">x</a>',
    });
    w.fake.deliver(login.request, login.response);
    await settle();
    w.fake.selectProjectSilently(A);
    held.open();
    await settle();
    expect(w.fake.current).toBe(A);
    expect(
      w.fake.sentEvents<ProjectDto>("radar:project").map((p) => p.projectId),
    ).toContain(B);
    // Past the batch's 60 s wait and the drain, with the ticks in A.
    await advance(w.fake, 65_000, 500);
    expect(w.fake.scopeAsked.get("b1.example.com")).toBeUndefined();
    expect(jobPosts(w.fake)).toEqual([]);
    expect(
      w.fake.server.sent.filter((s) => (s.body ?? "").includes("b1.example")),
    ).toEqual([]);
    // A's table has nothing of B's traffic: no login page, no harvested name, no Traffic mark.
    const rows = (await w.fake.call("snapshot")).rows;
    expect(rows.map((r) => [r.result.host, r.result.login])).toEqual([
      ["vpn.example.com", undefined],
    ]);
    expect(rows[0]?.marks.traffic).not.toBe(true);
    expect(savedHosts(w.fake.db, A)).toEqual(["vpn.example.com"]);
  });

  it("a silent switch to a Private project logs no server check failure", async () => {
    const db = await database(async (repo) => {
      await repo.setProjectState(B, { private: true });
    });
    const w = await started({ db });
    // Just before the hour, when the line asks the server again.
    await advance(w.fake, 3_599_500, 60_000);
    w.fake.selectProjectSilently(B);
    await advance(w.fake, 2000);
    expect(w.fake.logs.filter((l) => l.startsWith("error"))).toEqual([]);
    expect(w.fake.server.log()).toEqual(["GET /api/v1/meta"]);
  });

  it("without an open project nothing is shown, queued or sent", async () => {
    const w = await started({ current: undefined });
    const snap = await w.fake.call("snapshot");
    expect(snap.project).toEqual({
      private: false,
      loadFailed: false,
      savingFails: false,
      privateSaveFailed: false,
      switchLoadFailed: false,
    });
    expect(snap.rows).toEqual([]);
    expect(
      await rejects(w.fake.call("findAndCheck", "example.com", false)),
    ).toBe(NO_PROJECT);
    expect(await rejects(w.fake.call("setPrivate", true))).toBe(NO_PROJECT);
    await advance(w.fake, 3_600_000, 60_000);
    expect(w.fake.server.log()).toEqual([]);
  });

  it("diagnostics give the real facts and no project data", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
    });
    const w = await started({ db });
    const text = await w.fake.call("diagnostics");
    expect(text).toContain("Plugin: 0.3.0\n");
    expect(text).toContain("Caido: 0.60.0\n");
    expect(text).toMatch(/\nOS: \S/);
    expect(text).toContain("Direct connection: off\n");
    expect(text).toContain("Results: 1 rows, 0 jobs\n");
    expect(text).not.toContain("example.com");
  });

  it("findings of a job whose project is not open wait for its scope and are made, in scope only, when it opens", async () => {
    const db = await database(async (repo) => {
      await repo.setProjectState(A, { scopeId: "s1" });
    });
    const w = await started({
      db,
      names: { [A]: "Client A", [B]: "Client B" },
    });
    w.fake.scopes.set("s1", new Set(["vpn.example.com"]));
    await w.fake.call("setOptions", { includeOutOfScope: false });
    const poll = gate<Answer>();
    w.fake.server.poll = () => poll.promise;
    await w.fake.call("findAndCheck", "example.com", false);
    await settle();

    // A is left mid-job: Caido can answer scope only for the open project, so A's scope is not known now.
    await w.fake.switchProject(B);
    await settle();
    poll.open(
      page(
        [
          checkEvent(1, "example.com", true),
          checkEvent(2, "vpn.example.com", false),
          { seq: 3, event: "done", data: {} },
        ],
        3,
        true,
      ),
    );
    await settle();
    await advance(w.fake, 1000);
    expect(w.fake.caido.titles()).toEqual([]);
    expect(
      w.fake.sentEvents<PendingDto>("radar:pending").at(-1)?.projects,
    ).toEqual([
      { projectId: A, projectName: "Client A", findings: 0, ifInScope: 2 },
    ]);
    // Only the hosts in A's scope will get theirs, so the strip says "up to".
    expect(pendingText(0, "Client A", 2)).toBe(
      "Up to 2 findings wait until Client A is open",
    );

    // Back in A: the host in A's scope gets its finding, the one out of it does not, and nothing waits any more.
    await w.fake.switchProject(A);
    await settle();
    expect(w.fake.caido.findings.map((f) => f.host)).toEqual([
      "vpn.example.com",
    ]);
    expect(w.fake.sentEvents<PendingDto>("radar:pending").at(-1)).toEqual({
      projects: [],
    });
    // A plugin reload finds nothing left to make.
    expect(await w.repo.findings.pending(A)).toEqual([]);
  });

  it("a load that works after a failed one keeps saved checks over hosts found since", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("x.example.com")], []);
    });
    db.failReadWhen = (sql) =>
      sql.includes("FROM hosts") ? new Error("database is locked") : undefined;
    const w = await started({ db });
    w.fake.server.subdomains = {
      domain: "example.com",
      subdomains: [{ host: "x.example.com" }, { host: "y.example.com" }],
    };
    await w.fake.call("findSubdomains", "example.com", false);
    await advance(w.fake, 2000);
    const found = await w.fake.call("snapshot");
    expect(
      Object.fromEntries(
        found.rows.map((r) => [r.result.host, r.result.status]),
      ),
    ).toEqual({ "x.example.com": "FOUND", "y.example.com": "FOUND" });

    db.failReadWhen = undefined;
    await w.fake.switchProject(B);
    await w.fake.switchProject(A);
    await advance(w.fake, 2000);
    const shown = await w.fake.call("snapshot");
    expect(
      Object.fromEntries(
        shown.rows.map((r) => [r.result.host, r.result.status]),
      ),
    ).toEqual({ "x.example.com": "CHECKED", "y.example.com": "FOUND" });
    expect(savedRow(db, A, "x.example.com")).toMatchObject({
      status: "CHECKED",
    });
    expect(savedRow(db, A, "y.example.com")).toMatchObject({ status: "FOUND" });
  });

  it("a triage set while the saved results could not be loaded outlives the reload", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("x.example.com")], []);
    });
    db.failReadWhen = (sql) =>
      sql.includes("FROM hosts") ? new Error("database is locked") : undefined;
    const w = await started({ db });
    w.fake.server.subdomains = {
      domain: "example.com",
      subdomains: [{ host: "x.example.com" }],
    };
    await w.fake.call("findSubdomains", "example.com", false);
    await advance(w.fake, 2000);
    await w.fake.call(
      "triage",
      ["x.example.com"],
      "IN_PROGRESS",
      "Call the owner.",
    );
    db.failReadWhen = undefined;
    await w.fake.switchProject(B);
    await w.fake.switchProject(A);
    await advance(w.fake, 2000);
    const row = (await w.fake.call("snapshot")).rows[0]!.result;
    expect([row.status, row.triage]).toEqual([
      "CHECKED",
      { status: "IN_PROGRESS", note: "Call the owner." },
    ]);
    expect(savedRow(db, A, "x.example.com")).toMatchObject({
      status: "CHECKED",
    });
    const [again] = (await w.repo.loadProject(A)).store.all();
    expect(again?.triage).toEqual({
      status: "IN_PROGRESS",
      note: "Call the owner.",
    });
  });

  it("the deletes of server jobs left running never hold up the page, time out after 10 s and are only logged", async () => {
    const db = await database(async (repo) => {
      await repo.setProjectState(A, { runningServerJobs: ["abc"] });
    });
    const w = await started({
      db,
      before: (fake) => {
        fake.server.hold = (s) => s.method === "DELETE";
      },
    });
    expect(w.fake.server.log()).toContain("DELETE /api/v1/jobs/abc");
    expect((await w.fake.call("snapshot")).project.projectId).toBe(A);
    await w.fake.call("setOptions", { lowest: "LOW" });
    expect(w.fake.logs.filter((l) => l.startsWith("error"))).toEqual([]);
    await advance(w.fake, 10_000, 1000);
    expect(
      w.fake.logs
        .filter((l) => l.startsWith("error"))
        .map((l) => l.split(":")[0]),
    ).toEqual(["error Hirdman Radar"]);
    expect(w.fake.logs.some((l) => l.includes("could not be deleted"))).toBe(
      true,
    );
    expect((await w.repo.projectState(A)).runningServerJobs).toEqual([]);
  });

  it("aFailedReAskAfterAScopeChangeAsksEveryHostAgain", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
    });
    const w = await started({ db });
    w.fake.scopes.set("s1", new Set());
    const scopeOf = async () =>
      (await w.fake.call("snapshot")).rows[0]!.marks.inScope;
    await w.fake.call("setScope", "s1");
    expect(await scopeOf()).toBe(false);
    // The scope changes, and Caido fails the first question after it: the failure is not kept, the next look asks again.
    w.fake.scopes.set("s1", new Set(["a.example.com"]));
    w.fake.scopeFails = 1;
    await w.fake.call("setScope", "s1");
    expect(await scopeOf()).toBeUndefined();
    expect(await scopeOf()).toBe(true);
    expect(w.fake.scopeAsked.get("a.example.com")).toBe(3);
  });

  it("aRowsScopeAfterADomainSwitchIsThatDomains", async () => {
    // Burp's table asked scope for the domain it switched to; the page gets every domain's rows, each asked for itself.
    const db = await database(async (repo) => {
      await repo.saveRows(
        A,
        [
          checked("a.example.com"),
          hostResult({
            host: "x.example.org",
            domain: "example.org",
            status: "CHECKED",
            stealer: 1,
            checkedAt: START - 60_000,
          }),
        ],
        [],
      );
    });
    const w = await started({ db });
    w.fake.scopes.set("s1", new Set(["x.example.org"]));
    await w.fake.call("setScope", "s1");
    const snap = await w.fake.call("snapshot");
    expect(
      Object.fromEntries(
        snap.rows.map((r) => [r.result.host, r.marks.inScope]),
      ),
    ).toEqual({ "a.example.com": false, "x.example.org": true });
    expect(w.fake.scopeAsked.get("x.example.org")).toBe(1);
  });

  it("check in-scope hosts lists every in-scope host, as Burp did, and says when HTTP History was read only in part", async () => {
    const w = await started();
    w.fake.scopes.set("s1", new Set());
    for (let i = 0; i < 10_000; i++) {
      w.fake.caido.traffic(`h${i}.example.org`, "/");
    }
    for (const h of ["a.example.com", "b.example.com"]) {
      w.fake.caido.traffic(h, "/");
      w.fake.scopes.get("s1")!.add(h);
    }
    await w.fake.call("setScope", "s1");
    const plan = await w.fake.call("checkInScope");
    expect(plan.hosts).toEqual(["a.example.com", "b.example.com"]);
    expect(plan.requestsLeftOut).toBeUndefined();

    // No cap on the hosts: the server's hourly limit paces them.
    for (let i = 0; i < 10_000; i++) {
      w.fake.scopes.get("s1")!.add(`h${i}.example.org`);
    }
    await w.fake.call("setScope", "s1");
    expect((await w.fake.call("checkInScope")).hosts).toHaveLength(10_002);
    expect(w.fake.logs).not.toContain(`log ${SCOPE_REQUESTS_LEFT_OUT}`);

    // Past the read cap the rest of HTTP History is left out, and the plan says so.
    for (let i = 0; i < 40_000; i++) {
      w.fake.caido.traffic("late.example.com", `/p${i}`);
    }
    w.fake.caido.traffic("later.example.com", "/");
    w.fake.scopes.get("s1")!.add("late.example.com");
    w.fake.scopes.get("s1")!.add("later.example.com");
    await w.fake.call("setScope", "s1");
    const capped = await w.fake.call("checkInScope");
    expect(capped.requestsLeftOut).toBe(true);
    expect(capped.hosts).toContain("late.example.com");
    expect(capped.hosts).not.toContain("later.example.com");
    expect(w.fake.logs).toContain(`log ${SCOPE_REQUESTS_LEFT_OUT}`);
  });

  it("check in-scope hosts asks Caido fresh: a host taken out of the scope after the first plan is not planned and never sent", async () => {
    const w = await started();
    w.fake.scopes.set("s1", new Set(["a.example.com", "partner.example.com"]));
    for (const h of ["a.example.com", "partner.example.com"]) {
      w.fake.caido.traffic(h, "/");
    }
    await w.fake.call("setScope", "s1");
    expect([...(await w.fake.call("checkInScope")).hosts].sort()).toEqual([
      "a.example.com",
      "partner.example.com",
    ]);
    // The user edits the scope in Caido: no event reaches the plugin, only the next question does.
    w.fake.scopes.set("s1", new Set(["a.example.com"]));
    const second = await w.fake.call("checkInScope");
    expect(second.hosts).toEqual(["a.example.com"]);
    await w.fake.call("checkHosts", [...second.hosts], false);
    await settle();
    expect(
      w.fake.server.sent.some((s) => s.body?.includes("partner") === true),
    ).toBe(false);
    // The fresh answers replace the session's: the rows show the new scope.
    const marks = Object.fromEntries(
      (await w.fake.call("snapshot")).rows.map((r) => [
        r.result.host,
        r.marks.inScope,
      ]),
    );
    expect(marks["partner.example.com"] ?? false).toBe(false);
  });

  it("a call that names the project the page showed is refused when another project is open, and acts when it is the open one", async () => {
    const db = await database(async (repo) => {
      await repo.saveRows(A, [checked("a.example.com")], []);
    });
    const w = await started({ db });
    const changed = PROJECT_CHANGED;
    // The page showed B; Caido has A open.
    expect(
      await rejects(w.fake.call("importJson", exportOf(["x.example.com"]), B)),
    ).toBe(IMPORT_PROJECT_CHANGED);
    expect(await rejects(w.fake.call("remove", ["a.example.com"], B))).toBe(
      changed,
    );
    expect(
      await rejects(w.fake.call("triage", ["a.example.com"], "DONE", "n", B)),
    ).toBe(changed);
    expect(await rejects(w.fake.call("setScope", "s1", B))).toBe(changed);
    const rows = async (): Promise<string[]> =>
      (await w.fake.call("snapshot")).rows.map((r) => r.result.host);
    expect(await rows()).toEqual(["a.example.com"]);
    expect((await w.fake.call("snapshot")).project.scopeId).toBeUndefined();
    // Not given (the RPC turns undefined into null), or the open project: the call goes through.
    expect(
      await w.fake.call(
        "importJson",
        exportOf(["x.example.com"]),
        null as never,
      ),
    ).toMatchObject({ kind: "imported" });
    expect(
      await w.fake.call("importJson", exportOf(["y.example.com"]), A),
    ).toMatchObject({ kind: "imported" });
    await w.fake.call("remove", ["a.example.com"], A);
    expect((await rows()).sort()).toEqual(["x.example.com", "y.example.com"]);
  });

  it("a scope question for a project that is no longer the open one is not asked and not kept", async () => {
    const w = await started();
    w.fake.scopes.set("s1", new Set(["a.example.com"]));
    await w.fake.call("setScope", "s1");
    const inner = w.radar as unknown as {
      p: {
        here(): Promise<{ id: string; scope: Map<string, boolean> }>;
        view: {
          askScope(
            pd: { id: string; scope: Map<string, boolean> },
            host: string,
          ): boolean | undefined;
        };
      };
    };
    const pd = await inner.p.here();
    // Caido now has B open; a scan that began in A is still asking.
    await w.fake.switchProject(B);
    const asked = w.fake.scopeAsked.get("a.example.com");
    expect(inner.p.view.askScope(pd, "a.example.com")).toBeUndefined();
    expect(w.fake.scopeAsked.get("a.example.com")).toBe(asked);
    expect(pd.scope.has("a.example.com")).toBe(false);
  });

  it("opening the page again asks Caido for the scope again and sends nothing to the radar server", async () => {
    const w = await started();
    w.fake.caido.traffic("a.example.com", "/");
    w.fake.scopes.set("s1", new Set(["a.example.com"]));
    await w.fake.call("setScope", "s1");
    const inScope = async (): Promise<boolean | undefined> =>
      (await w.fake.call("snapshot")).rows.find(
        (r) => r.result.host === "a.example.com",
      )?.marks.inScope;
    await w.fake.call("importJson", exportOf(["a.example.com"]));
    expect(await inScope()).toBe(true);
    w.fake.scopes.set("s1", new Set());
    const sent = w.fake.server.log().length;
    expect(await inScope()).toBe(false);
    expect(w.fake.server.log()).toHaveLength(sent);
  });

  it("checkServer asks the server again, as Burp's Try again did", async () => {
    const w = await started({
      before: (fake) => {
        fake.server.override = () => json({ error: "busy" }, 503);
      },
    });
    const failed = (await w.fake.call("snapshot")).meta.line;
    expect(failed.tryAgain).toBe(true);
    w.fake.server.override = undefined;
    await w.fake.call("checkServer");
    await settle();
    expect(w.fake.server.log()).toEqual([
      "GET /api/v1/meta",
      "GET /api/v1/meta",
    ]);
    const line = (await w.fake.call("snapshot")).meta.line;
    expect(line.tryAgain).toBe(false);
    expect(line.text).toContain("Free limits");
  });

  it("checkServer sends nothing in a Private project or without an open project", async () => {
    const w = await started();
    await w.fake.call("setPrivate", true);
    await w.fake.call("checkServer");
    await settle();
    expect(w.fake.server.log()).toEqual(["GET /api/v1/meta"]);
    expect((await w.fake.call("snapshot")).meta.line).toEqual(OFF_FOR_PROJECT);

    const none = await started({ current: undefined });
    await none.fake.call("checkServer");
    await settle();
    expect(none.fake.server.log()).toEqual([]);
  });

  it("the first-run notice stays dismissed once Got it is pressed, across a reload", async () => {
    const db = await database();
    const w = await started({ db });
    expect((await w.fake.call("snapshot")).noticeSeen).toBe(false);
    await w.fake.call("dismissNotice");
    expect((await w.fake.call("snapshot")).noticeSeen).toBe(true);
    w.radar.close();
    const again = await started({ db });
    expect((await again.fake.call("snapshot")).noticeSeen).toBe(true);
  });

  it("a settings or Private switch read that fails is shown, and the switch is read again when the project opens", async () => {
    const db = await database();
    db.failReadWhen = (sql) =>
      sql.includes("FROM settings") || sql.includes("FROM project_state")
        ? new Error("database is locked")
        : undefined;
    const w = await started({ db });
    const first = await w.fake.call("snapshot");
    expect(first.settingsLoadFailed).toBe(true);
    expect(first.project).toMatchObject({
      private: true,
      switchLoadFailed: true,
    });
    db.failReadWhen = undefined;
    await w.fake.switchProject(B);
    await w.fake.switchProject(A);
    await settle();
    const again = await w.fake.call("snapshot");
    expect(again.project).toMatchObject({
      private: false,
      switchLoadFailed: false,
    });
  });

  it("every call from Caido wakes its runtime once it has settled: API calls, findings, project changes, responses", async () => {
    // Caido's runtime stops polling the plugin's timers and database calls after a call into the plugin that
    // ended without starting one: the radar's own finding made the jobs and findings stand still.
    let wakes = 0;
    const w = await started({
      wake: () => {
        wakes++;
      },
    });
    const at = (): number => wakes;

    const before = at();
    await w.fake.call("snapshot");
    expect(at()).toBe(before + 1);

    const own = {
      getId: () => "1",
      getReporter: () => "Hirdman Radar",
      getRequestId: () => "1",
    } as unknown as Finding;
    await w.fake.findingCreated(own);
    expect(at()).toBe(before + 2);

    await w.fake.switchProject(B);
    // The plugin and the traffic hook each hear the change.
    expect(at()).toBe(before + 4);

    deliverTo(w.fake, B, "a1.example.com");
    await settle();
    expect(at()).toBe(before + 5);
  });
});

/** An export of this plugin with checked hosts. */
function exportOf(hosts: readonly string[]): string {
  return exportJson(
    hosts.map((host) =>
      hostResult({
        host,
        domain: "example.com",
        status: "CLEAN",
        checkedAt: START - 60_000,
      }),
    ),
    {
      inScope: () => false,
      nowMs: START,
      version: "0.3.0",
      domain: "example.com",
      site: undefined,
    },
  );
}
