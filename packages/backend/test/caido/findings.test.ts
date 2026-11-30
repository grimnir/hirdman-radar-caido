/* eslint-disable compat/compat -- tests run in Node */
import type {
  Finding as CaidoFinding,
  FindingSpec,
  Project,
} from "caido:utils";
import {
  DEFAULT_OPTIONS,
  finding,
  type FindingOptions,
  hostResult,
  type HostResult,
  type HostStatus,
  type LoginPage,
  planFindings,
  planLoginFinding,
  type PlannedFinding,
  withLogin,
} from "core";
import { describe, expect, it } from "vitest";

import { CaidoFindings, MAX_OTHER_PER_HOST } from "../../src/caido/findings";
import { type CaidoProjects, caidoProjects } from "../../src/caido/projects";
import { PendingFindings } from "../../src/services/pending-findings";
import { ProjectSwitch } from "../../src/services/project-state";
import type { Repo } from "../../src/storage/repo";
import type { BackendSDK } from "../../src/types";
import { FakeFindingsSdk } from "../fakes/fake-findings-sdk";
import { P1, P2, reopen, setup, type Setup } from "../storage/samples";

// Ports the cases of Java BurpIssuesTest and BurpFindingsTest that are about which findings are made and counted. Burp
// walked its site map for the issues it had; Caido gives a finding by its dedupe key, forgets the key once the finding
// is deleted, and writes only into the current project, so the plugin keeps what it made in created_findings.
// Java ScopeIssuesTest is ported in test/services/scope-findings.test.ts.

const P = "Hirdman Radar: ";
const STEALER = "Host found in infostealer logs";
const WORK = "Work email addresses found in breaches";
const LOGIN = "Login page on a host with leaked records";
const VPN = "vpn.example.com";
const OPTIONS: FindingOptions = {
  auto: true,
  includeOutOfScope: false,
  lowest: "LOW",
};
const LOGIN_PAGE: LoginPage = {
  kind: "PASSWORD_FORM",
  label: "Password form",
  path: "/login",
};

function key(host: string, kind: string): string {
  return `hirdman-radar:${host}:${kind}`;
}

/** Java's row(host, status, names...): the server's findings named as Java names them, 3 infostealer records. */
function row(host: string, status: HostStatus, ...names: string[]): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status,
    stealer: 3,
    findings: names.map((n) =>
      finding({
        kind: n === WORK ? "work_accounts" : "stealer_logs",
        severity: "high",
        confidence: "tentative",
        name: n,
        detail: "<p>d</p>",
        background: "<p>b</p>",
        remediation: "<p>r</p>",
      }),
    ),
    checkedAt: 0,
  });
}

function plan(...rows: HostResult[]): PlannedFinding[] {
  return rows.flatMap((r) => planFindings(r, true, OPTIONS));
}

function projectsOf(caido: FakeFindingsSdk): CaidoProjects {
  return {
    currentId: () => Promise.resolve(caido.current),
    onChange: () => undefined,
    listIds: () => Promise.resolve([]),
  };
}

interface World {
  readonly s: Setup;
  readonly caido: FakeFindingsSdk;
  readonly findings: CaidoFindings;
}

async function world(current = P1): Promise<World> {
  const s = await setup();
  const caido = new FakeFindingsSdk(current);
  return { s, caido, findings: over(s, caido, s.repo) };
}

function over(s: Setup, caido: FakeFindingsSdk, repo: Repo): CaidoFindings {
  return new CaidoFindings(caido.sdk, repo, projectsOf(caido), (m, cause) => {
    s.logs.push(m);
    if (cause !== undefined) s.causes.push(cause);
  });
}

const AUTO = { force: false };
const FORCE = { force: true };

function count(calls: readonly string[], prefix: string): number {
  return calls.filter((c) => c.startsWith(prefix)).length;
}

function base64(s: string): string {
  return Buffer.from(s, "latin1").toString("base64");
}

describe("CaidoFindings", () => {
  it("writing into a project that is not current is impossible: it goes to pending", async () => {
    const w = await world(P2);
    const planned = plan(row(VPN, "CHECKED", STEALER, WORK));
    expect(await w.findings.create(P1, planned, AUTO)).toEqual({
      created: 0,
      pending: 2,
    });
    expect(w.caido.calls).toEqual([]);
    expect(w.caido.findings).toEqual([]);
    expect(w.caido.created).toEqual([]);
    const pending = await w.s.repo.findings.pending(P1);
    expect(pending.map((r) => [r.host, r.kind, r.state])).toEqual([
      [VPN, "stealer_logs", "pending"],
      [VPN, "work_accounts", "pending"],
    ]);
    expect(pending.map((r) => r.payload)).toEqual(planned);
    expect(await w.s.repo.findings.pending(P2)).toEqual([]);
    // Forced creation does not write into another project either.
    expect(await w.findings.create(P1, planned, FORCE)).toEqual({
      created: 0,
      pending: 2,
    });
    expect(w.caido.calls).toEqual([]);
    // Without any current project nothing is written.
    w.caido.current = undefined;
    expect(await w.findings.create(P1, planned, AUTO)).toEqual({
      created: 0,
      pending: 2,
    });
    expect(w.caido.calls).toEqual([]);
  });

  it("pending findings are created when their project becomes current", async () => {
    const w = await world(P2);
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER, WORK)), AUTO);
    expect(await w.findings.drainPending(P1)).toBe(0);
    expect(w.caido.calls).toEqual([]);
    w.caido.current = P1;
    expect(await w.findings.drainPending(P1)).toBe(2);
    expect(w.caido.titles()).toEqual([P + STEALER, P + WORK]);
    expect(await w.s.repo.findings.pending(P1)).toEqual([]);
    const rec = await w.s.repo.findings.get(P1, VPN, "stealer_logs");
    expect(rec?.state).toBe("created");
    expect(rec?.findingId).toBe(w.caido.finding(key(VPN, "stealer_logs"))?.id);
    // A reload of the plugin finds them pending in its database.
    const s2 = await setup();
    const caido2 = new FakeFindingsSdk(P2);
    await over(s2, caido2, s2.repo).create(
      P1,
      plan(row(VPN, "CHECKED", STEALER)),
      AUTO,
    );
    caido2.current = P1;
    expect(await over(s2, caido2, reopen(s2)).drainPending(P1)).toBe(1);
    expect(caido2.titles()).toEqual([P + STEALER]);
  });

  it("pending findings stay pending while that project is Private", async () => {
    const w = await world(P2);
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER, WORK)), AUTO);
    w.caido.current = P1;
    // A switch not loaded yet counts as Private.
    const notLoaded = new ProjectSwitch(w.s.repo);
    expect(
      await new PendingFindings(w.findings, notLoaded, {
        options: () => DEFAULT_OPTIONS,
      }).drain(P1),
    ).toBe(0);
    const privacy = new ProjectSwitch(w.s.repo);
    await privacy.load(P1);
    await privacy.setPrivate(P1, true);
    const pending = new PendingFindings(w.findings, privacy, {
      options: () => DEFAULT_OPTIONS,
    });
    expect(await pending.drain(P1)).toBe(0);
    expect(w.caido.calls).toEqual([]);
    expect(await w.s.repo.findings.pending(P1)).toHaveLength(2);
    await privacy.setPrivate(P1, false);
    expect(await pending.drain(P1)).toBe(2);
    expect(w.caido.titles()).toEqual([P + STEALER, P + WORK]);
  });

  it("pending findings wait while findings are not created automatically", async () => {
    const w = await world(P2);
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO);
    w.caido.current = P1;
    const privacy = new ProjectSwitch(w.s.repo);
    await privacy.load(P1);
    let options = { ...DEFAULT_OPTIONS, autoFindings: false };
    const pending = new PendingFindings(w.findings, privacy, {
      options: () => options,
    });
    expect(await pending.drain(P1)).toBe(0);
    expect(await pending.drain(undefined)).toBe(0);
    expect(w.caido.calls).toEqual([]);
    options = DEFAULT_OPTIONS;
    expect(await pending.drain(P1)).toBe(1);
  });

  it("reuses the GET / record for a host", async () => {
    const w = await world();
    expect(
      await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO),
    ).toEqual({ created: 1, pending: 0 });
    expect(w.caido.created).toEqual([
      {
        host: VPN,
        port: 443,
        isTls: true,
        method: "GET",
        path: "/",
        query: "",
        raw: base64(`GET / HTTP/1.1\r\nHost: ${VPN}\r\n\r\n`),
        source: "PLUGIN",
      },
    ]);
    const root = w.caido.requests.find((r) => r.source === "PLUGIN")?.id;
    expect(root).toBeDefined();
    expect(w.caido.finding(key(VPN, "stealer_logs"))?.requestId).toBe(root);
    expect(
      (await w.s.repo.findings.get(P1, VPN, "stealer_logs"))?.requestId,
    ).toBe(root);
    // After a reload, a new finding of the host uses the same record; another host gets its own, once.
    const again = over(w.s, w.caido, reopen(w.s));
    expect(
      await again.create(
        P1,
        plan(
          row(VPN, "CHECKED", STEALER, WORK),
          row("mail.example.com", "CHECKED", STEALER, WORK),
        ),
        AUTO,
      ),
    ).toEqual({ created: 3, pending: 0 });
    expect(w.caido.created.map((c) => c["host"])).toEqual([
      VPN,
      "mail.example.com",
    ]);
    expect(w.caido.finding(key(VPN, "work_accounts"))?.requestId).toBe(root);
    const mail = w.caido.finding(key("mail.example.com", "stealer_logs"));
    expect(
      w.caido.finding(key("mail.example.com", "work_accounts"))?.requestId,
    ).toBe(mail?.requestId);
  });

  it("a later call that plans only a new kind reuses the earlier GET / record", async () => {
    const w = await world();
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO);
    const root = w.caido.finding(key(VPN, "stealer_logs"))?.requestId;
    expect(
      await w.findings.create(P1, plan(row(VPN, "CHECKED", WORK)), AUTO),
    ).toEqual({ created: 1, pending: 0 });
    expect(w.caido.created).toHaveLength(1);
    expect(w.caido.finding(key(VPN, "work_accounts"))?.requestId).toBe(root);
  });

  it("refuses a GET / record for a host that is not a normalized name", async () => {
    const w = await world();
    const [stealer] = plan(row(VPN, "CHECKED", STEALER));
    if (stealer === undefined) throw new Error("no plan");
    const odd = { ...stealer, host: "VPN.example.com" };
    expect(await w.findings.create(P1, [odd], AUTO)).toEqual({
      created: 0,
      pending: 0,
    });
    expect(w.caido.created).toEqual([]);
    expect(w.s.logs).toEqual([
      "Hirdman Radar: findings for VPN.example.com could not be created",
    ]);
  });

  it("reuses the GET / record when Caido's query lists it", async () => {
    const w = await world();
    w.caido.queryShowsPluginRecords = true;
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO);
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER, WORK)), AUTO);
    expect(w.caido.created).toHaveLength(1);
    expect(w.caido.finding(key(VPN, "work_accounts"))?.requestId).toBe(
      w.caido.finding(key(VPN, "stealer_logs"))?.requestId,
    );
  });

  it("anchors to the last stored request when there is one", async () => {
    const w = await world();
    w.caido.traffic(VPN, "/old");
    const newest = w.caido.traffic(VPN, "/new");
    w.caido.traffic("other.example.com", "/later");
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER, WORK)), AUTO);
    expect(w.caido.created).toEqual([]);
    expect(w.caido.finding(key(VPN, "stealer_logs"))?.requestId).toBe(newest);
    expect(w.caido.finding(key(VPN, "work_accounts"))?.requestId).toBe(newest);
    expect(w.caido.calls.filter((c) => c.startsWith("requests.query"))).toEqual(
      [`requests.query req.host.eq:"${VPN}" req.created_at desc first 1`],
    );
  });

  it("login-page finding anchors to the login request", async () => {
    const w = await world();
    const login = w.caido.traffic(VPN, "/login");
    // A newer request under the login path: the id the traffic noted still wins.
    w.caido.traffic(VPN, "/login/again");
    const later = w.caido.traffic(VPN, "/after");
    const r = withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE);
    const planned = plan(r);
    expect(planned.map((p) => p.title)).toEqual([P + STEALER, P + LOGIN]);
    await w.findings.create(P1, planned, {
      force: false,
      loginRequests: new Map([[VPN, login]]),
    });
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    expect(w.caido.finding(key(VPN, "stealer_logs"))?.requestId).toBe(later);
    // Pending, the login request is kept for when the project is open again.
    const mailLogin = w.caido.traffic("mail.example.com", "/login");
    w.caido.traffic("mail.example.com", "/login/again");
    w.caido.current = P2;
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row("mail.example.com", "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      {
        force: false,
        loginRequests: new Map([["mail.example.com", mailLogin]]),
      },
    );
    w.caido.current = P1;
    expect(await over(w.s, w.caido, reopen(w.s)).drainPending(P1)).toBe(1);
    expect(
      w.caido.finding(key("mail.example.com", "login_page"))?.requestId,
    ).toBe(mailLogin);
  });

  it("a login finding finds the stored login page when the traffic gave no id", async () => {
    const w = await world();
    w.caido.traffic(VPN, "/Login/old");
    w.caido.traffic(VPN, "/login/style.css");
    const login = w.caido.traffic(VPN, "/LOGIN");
    const later = w.caido.traffic(VPN, "/after");
    const planned = plan(withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE));
    await w.findings.create(P1, planned, AUTO);
    // The newest request under the login path, case ignored, as Burp's lookup.
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    expect(w.caido.finding(key(VPN, "stealer_logs"))?.requestId).toBe(later);
    expect(w.caido.calls).toContain(
      `requests.query req.host.eq:"${VPN}" and req.path.like:"/login%" req.created_at desc first 1`,
    );
    expect(w.s.logs).toEqual([]);
    // A pending login finding finds it too, after a reload.
    const mailLogin = w.caido.traffic("mail.example.com", "/login");
    w.caido.current = P2;
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row("mail.example.com", "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    w.caido.traffic("mail.example.com", "/after");
    w.caido.current = P1;
    expect(await over(w.s, w.caido, reopen(w.s)).drainPending(P1)).toBe(1);
    expect(
      w.caido.finding(key("mail.example.com", "login_page"))?.requestId,
    ).toBe(mailLogin);
  });

  it("a login page that is not stored is logged once and the finding shows another request", async () => {
    const w = await world();
    const later = w.caido.traffic(VPN, "/after");
    const planned = planLoginFinding(
      withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
      true,
      OPTIONS,
    );
    await w.findings.create(P1, planned, AUTO);
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(later);
    w.caido.deleteFinding(key(VPN, "login_page"));
    await w.findings.create(P1, planned, FORCE);
    expect(w.caido.titles()).toEqual([P + LOGIN]);
    expect(w.s.logs).toEqual([
      `Hirdman Radar: the login page of ${VPN} is not stored in Caido, so its finding shows another request to the host`,
    ]);
  });

  it("a finding the user deleted is not recreated automatically but is recreated by force", async () => {
    const w = await world();
    const planned = plan(row(VPN, "CHECKED", STEALER));
    expect(await w.findings.create(P1, planned, AUTO)).toEqual({
      created: 1,
      pending: 0,
    });
    const first = w.caido.finding(key(VPN, "stealer_logs"))?.id;
    w.caido.deleteFinding(key(VPN, "stealer_logs"));
    expect(await w.findings.create(P1, planned, AUTO)).toEqual({
      created: 0,
      pending: 0,
    });
    expect((await w.s.repo.findings.get(P1, VPN, "stealer_logs"))?.state).toBe(
      "deleted",
    );
    expect(await w.findings.create(P1, planned, AUTO)).toEqual({
      created: 0,
      pending: 0,
    });
    // Pending creation follows the same rule.
    w.caido.current = P2;
    expect(await w.findings.create(P1, planned, AUTO)).toEqual({
      created: 0,
      pending: 0,
    });
    w.caido.current = P1;
    expect(w.caido.findings).toEqual([]);
    expect(await w.findings.create(P1, planned, FORCE)).toEqual({
      created: 1,
      pending: 0,
    });
    const rec = await w.s.repo.findings.get(P1, VPN, "stealer_logs");
    expect(rec?.state).toBe("created");
    expect(rec?.findingId).toBe(w.caido.finding(key(VPN, "stealer_logs"))?.id);
    expect(rec?.findingId).not.toBe(first);
    expect(count(w.caido.calls, "findings.create")).toBe(2);
  });

  it("the description that reaches sdk.findings.create is the escaped text", async () => {
    const w = await world();
    const specs: FindingSpec[] = [];
    w.caido.duringCreate = (spec) => {
      specs.push(spec);
    };
    const r = hostResult({
      host: VPN,
      domain: "example.com",
      status: "CHECKED",
      stealer: 3,
      findings: [
        finding({
          kind: "stealer_logs",
          severity: "high",
          confidence: "tentative",
          name: "<b>Leaks</b>",
          detail:
            '<img src="https://example.org/beacon.png"> ![x](https://example.org/i.png) **bold** <script>x</script>',
          background: "<p>b</p>",
          remediation: "<p>r</p>",
        }),
      ],
    });
    const planned = plan(r);
    await w.findings.create(P1, planned, AUTO);
    expect(specs).toHaveLength(1);
    expect(specs[0]?.description).toBe(planned[0]?.description);
    expect(specs[0]?.title).toBe(planned[0]?.title);
    expect(specs[0]?.reporter).toBe("Hirdman Radar");
    expect(specs[0]?.dedupeKey).toBe(key(VPN, "stealer_logs"));
    // The planner's escaping is what Caido gets: no raw tag or image survives.
    expect(specs[0]?.description).not.toMatch(/<img|<script|!\[/);
    expect(specs[0]?.description).toContain("&lt;img");
  });

  it("a project switch while Caido is asked for the finding records nothing as made or deleted", async () => {
    const w = await world();
    // Caido has the finding, but the project changes before the answer is written down.
    w.caido.addFinding(VPN, "Hirdman Radar", false, key(VPN, "stealer_logs"));
    w.caido.duringGet = () => {
      w.caido.current = P2;
    };
    expect(
      await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO),
    ).toEqual({ created: 0, pending: 1 });
    expect((await w.s.repo.findings.get(P1, VPN, "stealer_logs"))?.state).toBe(
      "pending",
    );
    // A made finding Caido does not list is not marked deleted after a switch.
    const v = await world();
    await v.findings.create(P1, plan(row(VPN, "CHECKED", WORK)), AUTO);
    v.caido.deleteFinding(key(VPN, "work_accounts"));
    v.caido.duringGet = () => {
      v.caido.current = P2;
    };
    expect(
      await v.findings.create(P1, plan(row(VPN, "CHECKED", WORK)), AUTO),
    ).toEqual({ created: 0, pending: 0 });
    expect((await v.s.repo.findings.get(P1, VPN, "work_accounts"))?.state).toBe(
      "created",
    );
  });

  it("a database error on one host is logged and the other hosts go on", async () => {
    const w = await world();
    let reads = 0;
    w.s.db.failReadWhen = (sql) =>
      sql.includes(
        "FROM created_findings WHERE project_id = ? AND host = ? AND kind = ?",
      ) && reads++ === 0
        ? new Error("database busy")
        : undefined;
    expect(
      await w.findings.create(
        P1,
        plan(
          row(VPN, "CHECKED", STEALER),
          row("mail.example.com", "CHECKED", STEALER),
        ),
        AUTO,
      ),
    ).toEqual({ created: 1, pending: 0 });
    expect(w.caido.titles()).toEqual([P + STEALER]);
    expect(
      w.caido.finding(key("mail.example.com", "stealer_logs")),
    ).toBeDefined();
    expect(w.s.logs).toEqual([
      `Hirdman Radar: findings for ${VPN} could not be created`,
    ]);
    expect((w.s.causes[0] as Error).message).toBe("database busy");
  });

  it("a project switch between two findings sends the rest to pending", async () => {
    const w = await world();
    w.caido.duringCreate = () => {
      w.caido.current = P2;
    };
    expect(
      await w.findings.create(
        P1,
        plan(row(VPN, "CHECKED", STEALER, WORK)),
        AUTO,
      ),
    ).toEqual({ created: 1, pending: 1 });
    expect(w.caido.titles()).toEqual([P + STEALER]);
    expect((await w.s.repo.findings.pending(P1)).map((r) => r.kind)).toEqual([
      "work_accounts",
    ]);
  });

  it("a project switch while the request is looked up makes no GET / record and no finding", async () => {
    const w = await world();
    w.caido.duringQuery = () => {
      w.caido.current = P2;
    };
    expect(
      await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO),
    ).toEqual({ created: 0, pending: 1 });
    expect(w.caido.created).toEqual([]);
    expect(count(w.caido.calls, "findings.create")).toBe(0);
    // With traffic to show, a switch after the lookup still stops the write.
    w.caido.current = P1;
    w.caido.traffic(VPN);
    expect(await w.findings.drainPending(P1)).toBe(0);
    expect(count(w.caido.calls, "findings.create")).toBe(0);
    expect(await w.s.repo.findings.pending(P1)).toHaveLength(1);
  });

  // not ported: creatingAgainIgnoresAWalkThatStartedBeforeIt (Burp's walk of its site map; Caido answers by dedupe key)
  // not ported: aBatchOfHostsIsOneWalkOfBurpsIssues (as above)
  // not ported: burpsIssuesAreWalkedForTheirRootsOnly (as above)
  // not ported: theWalkDoesNotHoldUpTheScanner (no passive scan check in Caido)
  // not ported: checkedRowsGatherIntoOneBatchOnTheBurpThread (gathering rows into batches is the wiring's)
  // not ported: gatheredRowsGetNoIssueWhenTheyAreNotAutomatic (the auto option is the caller's, as the planner says)
  // not ported: aLoginNoteCreatesOnlyTheLoginIssue (planLoginFinding's, covered by the planner tests)
  // not ported: theScanCheckAndNonLoginIssuesGetNoLookup (no passive scan check in Caido)
  // not ported: afterUnloadGatheredRowsAreDropped (Caido's backend has no unload event)
  // not ported: unloadDuringTheWalkAddsNoIssue (as above)
  // not ported: closeDuringTheLoginLookupAddsNoIssue (as above)
  // not ported: closeBetweenTwoAddsStopsTheRest (as above; a project switch between two findings is tested instead)
  // not ported: theWalkOfBurpsIssuesStopsAtTheNextNodeOnceUnloading (as above)
  // not ported: aHostWithEverythingCreatedIsNotLookedUpAgain (Caido has no deletion event, so each made finding is asked for again)
  // not ported: issuesAlreadyInBurpAreRememberedAndNotLookedUpAgain (as above)
  // not ported: reportAllCreatesWhatBecameDueAfterAScopeChange (scope is decided by the planner's caller)
  // not ported: outOfScopeHostIsSkipped (as above; covered by the planner tests)
  // not ported: specValuesMapToBurpEnums (Caido findings have no severity or confidence)
  // not ported: theScannerGetsTheMissingIssuesAndTheSiteMapPathThenSkipsThem (no passive scan check in Caido)
  // not ported: theScannerSkipsIssuesTheSiteMapPathOrBurpAlreadyHas (as above)
  // not ported: theScannerFollowsTheScopeAndStatusRules (as above)
  // not ported: aFailedLookupGivesTheScannerNothing (as above)
  // not ported: burpIsAskedOnlyForTheIssuesOfEachHostOncePerSession (Burp's walk of its site map)

  it("creatingAgainWaitsForABatchThatIsAddingTheSameIssue", async () => {
    const w = await world();
    let release: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const adding = new Promise<void>((r) => {
      reached = r;
    });
    w.caido.duringCreate = () =>
      new Promise<void>((r) => {
        reached();
        release = r;
      });
    const batch = w.findings.create(
      P1,
      plan(row(VPN, "CHECKED", STEALER)),
      AUTO,
    );
    await adding;
    w.caido.duringCreate = () => undefined;
    const menu = w.findings.create(
      P1,
      plan(row(VPN, "CHECKED", STEALER)),
      FORCE,
    );
    await new Promise((r) => setTimeout(r, 20));
    release();
    await Promise.all([batch, menu]);
    expect(w.caido.titles()).toEqual([P + STEALER]);
    expect(count(w.caido.calls, "findings.create")).toBe(1);
  });

  it("theLoginIssueCarriesThePageBurpStoredFoundInOnePassForTheBatch", async () => {
    const w = await world();
    const vpnLogin = w.caido.traffic(VPN, "/login");
    const webLogin = w.caido.traffic("web.example.com", "/login");
    const webHome = w.caido.traffic("web.example.com", "/home");
    const planned = [
      ...planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      ...planLoginFinding(
        withLogin(row("mail.example.com", "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      ...plan(
        withLogin(row("web.example.com", "CHECKED", STEALER), LOGIN_PAGE),
      ),
      ...plan(row("plain.example.com", "CHECKED", STEALER)),
    ];
    // Caido stores the login pages of vpn and web: they are found without any id from the traffic.
    await w.findings.create(P1, planned, AUTO);
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(vpnLogin);
    // Nothing stored for mail: no request of the host at all, so its finding shows the host's GET / record.
    const mail = w.caido.finding(key("mail.example.com", "login_page"));
    expect(w.caido.requests.find((r) => r.id === mail?.requestId)?.source).toBe(
      "PLUGIN",
    );
    expect(w.s.logs).toEqual([
      "Hirdman Radar: the login page of mail.example.com is not stored in Caido, so its finding shows another request to the host",
    ]);
    expect(
      w.caido.finding(key("web.example.com", "login_page"))?.requestId,
    ).toBe(webLogin);
    // The other findings of a host with a login page show its last stored request.
    expect(
      w.caido.finding(key("web.example.com", "stealer_logs"))?.requestId,
    ).toBe(webHome);
    expect(
      w.caido.requests.find(
        (r) =>
          r.id ===
          w.caido.finding(key("plain.example.com", "stealer_logs"))?.requestId,
      )?.source,
    ).toBe("PLUGIN");
    expect(w.caido.titles()).toEqual([
      P + LOGIN,
      P + LOGIN,
      P + STEALER,
      P + LOGIN,
      P + STEALER,
    ]);
  });

  it("noLookupWhenNoLoginIssueIsToBeCreated", async () => {
    const w = await world();
    w.caido.traffic(VPN, "/login");
    const lookups = (): number =>
      w.caido.calls.filter((c) => c.includes("req.path.like")).length;
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO);
    expect(lookups()).toBe(0);
    // Already made: nothing to create, nothing to look up.
    const loginOnly = planLoginFinding(
      withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
      true,
      OPTIONS,
    );
    await w.findings.create(P1, loginOnly, AUTO);
    expect(lookups()).toBe(1);
    await w.findings.create(P1, loginOnly, AUTO);
    expect(lookups()).toBe(1);
  });

  it("aFailedLookupStillCreatesTheIssueAndLogsIt", async () => {
    const w = await world();
    w.caido.traffic(VPN, "/login");
    w.caido.failQuery = (filter) =>
      filter.includes("req.path.like") ? new Error("walk failed") : undefined;
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.titles()).toEqual([P + LOGIN]);
    expect(w.s.logs).toEqual([
      `Hirdman Radar: the login pages of ${VPN} could not be read from Caido, so the findings show another request to the host`,
    ]);
    expect((w.s.causes[0] as Error).message).toBe("walk failed");
    // A stored request the traffic named that cannot be read is logged the same way.
    const s2 = await world();
    const login = s2.caido.traffic(VPN, "/login");
    s2.caido.failRequestGet = (id) =>
      id === login ? new Error("walk failed") : undefined;
    await s2.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      { force: false, loginRequests: new Map([[VPN, login]]) },
    );
    expect(s2.caido.titles()).toEqual([P + LOGIN]);
    expect(s2.s.logs).toEqual([
      `Hirdman Radar: the login pages of ${VPN} could not be read from Caido, so the findings show another request to the host`,
    ]);
  });

  it("reportsEachFindingOncePerSession", async () => {
    const w = await world();
    const planned = plan(row(VPN, "CHECKED", STEALER, WORK));
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(2);
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(0);
    expect(w.caido.titles()).toEqual([P + STEALER, P + WORK]);
  });

  it("creatingAgainRecreatesAnIssueDeletedInBurp", async () => {
    const w = await world();
    const planned = plan(row(VPN, "CHECKED", STEALER));
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(1);
    // Deleted in Caido: its dedupe key is gone, and the plugin still remembers the finding.
    w.caido.deleteFinding(key(VPN, "stealer_logs"));
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(0);
    expect((await w.findings.create(P1, planned, FORCE)).created).toBe(1);
    expect(count(w.caido.calls, "findings.create")).toBe(2);
    expect(w.caido.titles()).toEqual([P + STEALER]);
  });

  it("creatingAgainAsksBurpEachTimeAndSkipsWhatItHas", async () => {
    const w = await world();
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), AUTO);
    expect(
      (
        await w.findings.create(
          P1,
          plan(
            row(VPN, "CHECKED", STEALER),
            row("mail.example.com", "CHECKED"),
          ),
          FORCE,
        )
      ).created,
    ).toBe(0);
    expect(
      (await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), FORCE))
        .created,
    ).toBe(0);
    expect(
      count(w.caido.calls, `findings.get ${key(VPN, "stealer_logs")}`),
    ).toBe(3);
    expect(w.caido.titles()).toEqual([P + STEALER]);
  });

  it("anIssueBurpRefusesIsLoggedAndTheRestStillCount", async () => {
    const w = await world();
    w.caido.failCreate = (title) =>
      title === P + STEALER ? new Error("Caido says no") : undefined;
    const planned = plan(row(VPN, "CHECKED", STEALER, WORK));
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(1);
    expect(w.caido.titles()).toEqual([P + WORK]);
    expect(w.s.logs).toEqual([
      `Hirdman Radar: finding "${P}${STEALER}" for ${VPN} could not be created`,
    ]);
    expect((w.s.causes[0] as Error).message).toBe("Caido says no");
    w.caido.failCreate = undefined;
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(1);
  });

  it("aFailedLookupIsLoggedAndNothingIsAdded", async () => {
    const w = await world();
    w.caido.failGet = () => new Error("lookup failed");
    const planned = plan(row(VPN, "CHECKED", STEALER));
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(0);
    expect(w.caido.titles()).toEqual([]);
    expect(w.s.logs).toEqual([
      `Hirdman Radar: findings for ${VPN} could not be created`,
    ]);
    expect((w.s.causes[0] as Error).message).toBe("lookup failed");
    // The next call asks again, so a finding Caido already has is not made twice.
    w.caido.failGet = undefined;
    w.caido.addFinding(VPN, "Hirdman Radar", false, key(VPN, "stealer_logs"));
    expect((await w.findings.create(P1, planned, AUTO)).created).toBe(0);
    expect(count(w.caido.calls, "findings.create")).toBe(0);
  });

  it("issueAlreadyInTheSiteMapIsSkipped", async () => {
    const w = await world();
    w.caido.addFinding(VPN, "Hirdman Radar", false, key(VPN, "stealer_logs"));
    expect(
      (
        await w.findings.create(
          P1,
          plan(row(VPN, "CHECKED", STEALER, WORK)),
          AUTO,
        )
      ).created,
    ).toBe(1);
    expect(count(w.caido.calls, "findings.create")).toBe(1);
    expect(w.caido.finding(key(VPN, "work_accounts"))).toBeDefined();
    expect((await w.s.repo.findings.get(P1, VPN, "stealer_logs"))?.state).toBe(
      "created",
    );
  });

  it("rowWithoutFindingsAsksBurpNothing", async () => {
    const w = await world();
    expect(
      (await w.findings.create(P1, plan(row(VPN, "NOT_CHECKED")), AUTO))
        .created,
    ).toBe(0);
    expect(
      (await w.findings.create(P1, plan(row(VPN, "CLEAN")), AUTO)).created,
    ).toBe(0);
    expect(w.caido.calls).toEqual([]);
  });
});

describe("other reporters' findings", () => {
  // not ported: aShownDomainIsWalkedOnceForAllItsHosts (Burp's delayed walk per shown domain; Caido reads all findings when the page opens)
  // not ported: theRadarsOwnIssuesAndLowSeveritiesAreNotCounted (Caido findings have no severity; the reporter rule is tested below)
  // not ported: aReReportedIssueIsCountedOnce (Burp's key of name and base URL; a Caido finding is counted by its id)
  // not ported: theHandlerCountsNewIssuesOfKnownHostsOnly (severity rules; the reporter and host rules are tested below)
  // not ported: theHostOfAnIssueIsReadFromItsBaseUrlWithoutThePort (a Caido finding names its host)
  // not ported: aDomainIsQueuedOnceAndWalkedAgainOnlyForNewHosts (Burp's walk scheduling)
  // not ported: oneWalkPerDomainNeverPerHost (as above)
  // not ported: afterCloseNothingIsWalkedOrCounted (Caido's backend has no unload event)
  // not ported: theFirstReadMatchesHostsWhateverTheSchemeAndPort (Burp's site map filter)
  // not ported: aDomainTheUserHasLeftIsNotRead (Burp's walk scheduling)
  // not ported: aSkippedDomainIsReadAfterTheShortDelayWhenItComesBack (as above)

  it("counts other reporters' findings per host, not the radar's own or hidden ones", async () => {
    const w = await world();
    w.caido.pageSize = 2;
    w.caido.addFinding("a.example.com", "Other");
    w.caido.addFinding("a.example.com", "Other");
    w.caido.addFinding("a.example.com", "Hirdman Radar");
    w.caido.addFinding("a.example.com", "Third", true);
    w.caido.addFinding("b.example.com", "Third");
    w.caido.addFinding("c.example.com", "Other");
    expect(
      await w.findings.otherReporterCounts([
        "a.example.com",
        "b.example.com",
        "d.example.com",
      ]),
    ).toEqual(
      new Map([
        ["a.example.com", 2],
        ["b.example.com", 1],
        ["d.example.com", 0],
      ]),
    );
    expect(w.caido.calls).toEqual([
      "findings page start",
      "findings page 2",
      "findings page 4",
    ]);
  });

  it("a list cut short or holding odd findings is logged, never counted short in silence", async () => {
    const w = await world();
    w.caido.pageSize = 1;
    for (let i = 0; i < 201; i++) w.caido.addFinding("a.example.com", "Other");
    w.caido.oddNodes = 2;
    expect(
      (await w.findings.otherReporterCounts(["a.example.com"])).get(
        "a.example.com",
      ),
    ).toBe(MAX_OTHER_PER_HOST);
    expect(count(w.caido.calls, "findings page")).toBe(200);
    expect(w.s.logs).toEqual([
      "Hirdman Radar: 2 findings from Caido could not be read and were left out of the counts",
      "Hirdman Radar: the project holds more findings than the plugin reads (100000), the rest were left out of the counts",
    ]);
  });

  it("counts nothing without a current project", async () => {
    const w = await world();
    w.caido.current = undefined;
    w.caido.addFinding("a.example.com", "Other");
    expect(await w.findings.otherReporterCounts(["a.example.com"])).toEqual(
      new Map(),
    );
    expect(w.caido.calls).toEqual([]);
  });

  it("a finding another reporter creates adds to a counted host once", async () => {
    const w = await world();
    await w.findings.otherReporterCounts(["a.example.com"]);
    const id = w.caido.addFinding("a.example.com", "Other");
    const made = caidoFinding(w.caido, id);
    expect(await w.findings.findingCreated(made)).toEqual({
      host: "a.example.com",
      count: 1,
    });
    expect(await w.findings.findingCreated(made)).toBeUndefined();
    const own = w.caido.addFinding("a.example.com", "Hirdman Radar");
    expect(
      await w.findings.findingCreated(caidoFinding(w.caido, own)),
    ).toBeUndefined();
    const elsewhere = w.caido.addFinding("x.example.com", "Other");
    expect(
      await w.findings.findingCreated(caidoFinding(w.caido, elsewhere)),
    ).toBeUndefined();
    // Another project is open: its findings do not count for this one.
    w.caido.current = P2;
    const later = w.caido.addFinding("a.example.com", "Other");
    expect(
      await w.findings.findingCreated(caidoFinding(w.caido, later)),
    ).toBeUndefined();
  });

  it("memoryStaysBounded", async () => {
    const w = await world();
    await w.findings.otherReporterCounts(["a.example.com"]);
    let last: { host: string; count: number } | undefined;
    for (let i = 0; i < MAX_OTHER_PER_HOST + 50; i++) {
      const id = w.caido.addFinding("a.example.com", "Other");
      last =
        (await w.findings.findingCreated(caidoFinding(w.caido, id))) ?? last;
    }
    expect(MAX_OTHER_PER_HOST).toBe(200);
    expect(last?.count).toBe(MAX_OTHER_PER_HOST);
    expect(
      (await w.findings.otherReporterCounts(["a.example.com"])).get(
        "a.example.com",
      ),
    ).toBe(MAX_OTHER_PER_HOST);
  });

  it("anIssueThatCannotBeReadIsLoggedOnceAndNeverThrown", async () => {
    const w = await world();
    await w.findings.otherReporterCounts(["a.example.com"]);
    const broken = {
      getReporter: () => {
        throw new Error("broken");
      },
    } as unknown as CaidoFinding;
    expect(await w.findings.findingCreated(broken)).toBeUndefined();
    expect(await w.findings.findingCreated(broken)).toBeUndefined();
    expect(w.s.logs).toEqual([
      "Hirdman Radar: Caido findings count skipped a finding",
    ]);
  });
});

function caidoFinding(caido: FakeFindingsSdk, id: string): CaidoFinding {
  const f = caido.findings.find((x) => x.id === id);
  if (f === undefined) throw new Error(`no finding ${id}`);
  return {
    getId: () => f.id,
    getTitle: () => f.title,
    getDescription: () => f.description,
    getReporter: () => f.reporter,
    getDedupeKey: () => f.dedupeKey,
    getRequestId: () => f.requestId,
  };
}

type ProjectChange = Parameters<BackendSDK["events"]["onProjectChange"]>[0];

describe("CaidoProjects", () => {
  it("the current project, its changes and the list come from Caido", async () => {
    let current: Project | undefined = {
      getId: () => P1,
    } as unknown as Project;
    let onChange: ProjectChange | undefined;
    const caido = new FakeFindingsSdk(P1);
    const projects = caidoProjects({
      projects: { getCurrent: () => Promise.resolve(current) },
      events: {
        onProjectChange: (cb) => {
          onChange = cb;
        },
      },
      graphql: caido.sdk.graphql,
    });
    expect(await projects.currentId()).toBe(P1);
    current = undefined;
    expect(await projects.currentId()).toBeUndefined();
    const heard: (string | undefined)[] = [];
    projects.onChange((id) => heard.push(id));
    const sdk = {} as BackendSDK;
    await onChange?.(sdk, { getId: () => P2 } as unknown as Project);
    await onChange?.(sdk, null);
    expect(heard).toEqual([P2, undefined]);
    expect(await projects.listIds()).toEqual(["a", "b"]);
  });
});
