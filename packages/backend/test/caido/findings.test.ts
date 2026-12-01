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
  MAX_SEEN_BODY,
  planFindings,
  planLoginFinding,
  type PlannedFinding,
  withLogin,
} from "core";
import { describe, expect, it } from "vitest";

import {
  CaidoFindings,
  LOGIN_CANDIDATES,
  MAX_OTHER_PER_HOST,
} from "../../src/caido/findings";
import { type CaidoProjects, caidoProjects } from "../../src/caido/projects";
import { PendingFindings } from "../../src/services/pending-findings";
import { ProjectSwitch } from "../../src/services/project-state";
import type { Repo } from "../../src/storage/repo";
import type { BackendSDK } from "../../src/types";
import { FakeFindingsSdk, page } from "../fakes/fake-findings-sdk";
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
/** The login page as the browser got it: HTML with a password field. */
const FORM_PAGE = page(
  200,
  "text/html; charset=utf-8",
  '<form method="post"><input type="password" name="p"></form>',
);
const loginQuery = (host: string, prefix: string): string =>
  `requests.query req.host.eq:"${host}" and req.method.eq:"GET" and resp.code.gt:0 and req.path.like:"${prefix}%" req.created_at desc first ${String(LOGIN_CANDIDATES)}`;
const notStored = (host: string): string =>
  `Hirdman Radar: the login page of ${host} is not stored in Caido, so its finding shows another request to the host`;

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

const OWA: LoginPage = {
  kind: "KNOWN_PATH",
  label: "Outlook on the web",
  path: "/owa/",
};

/** Java BurpOrganizerTest's row(host, login, stealer, work, personal). */
function organizerRow(
  host: string,
  login: LoginPage,
  stealer: number,
  work: number,
  personal: number,
): HostResult {
  return hostResult({
    host,
    domain: "example.com",
    status: stealer + work + personal > 0 ? "CHECKED" : "CLEAN",
    stealer,
    work,
    personal,
    findings: [],
    checkedAt: 0,
    login,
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
/** A drain's scope test that says every host is in scope. */
const inAnyScope = (): boolean => true;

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
    expect(await w.findings.drainPending(P1, inAnyScope)).toBe(0);
    expect(w.caido.calls).toEqual([]);
    w.caido.current = P1;
    expect(await w.findings.drainPending(P1, inAnyScope)).toBe(2);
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
    expect(
      await over(s2, caido2, reopen(s2)).drainPending(P1, inAnyScope),
    ).toBe(1);
    expect(caido2.titles()).toEqual([P + STEALER]);
  });

  it("findings planned while their host's scope was not known wait, after a reload too, and are made only in scope", async () => {
    const w = await world(P2);
    const OTHER = "mail.example.com";
    const planned = [
      ...plan(row(VPN, "CHECKED", STEALER)),
      ...plan(row(OTHER, "CHECKED", STEALER)),
    ];
    // The project is opened before the batch is placed: they wait all the same, as their scope was not asked.
    w.caido.current = P1;
    expect(
      await w.findings.create(P1, planned, {
        ...AUTO,
        ifInScope: new Set([VPN, OTHER]),
      }),
    ).toEqual({ created: 0, pending: 2 });
    expect(w.caido.calls).toEqual([]);
    const waiting = await reopen(w.s).findings.pending(P1);
    expect(waiting.map((r) => [r.host, r.ifInScope])).toEqual([
      [VPN, true],
      [OTHER, true],
    ]);
    expect(
      await over(w.s, w.caido, reopen(w.s)).drainPending(
        P1,
        (host) => host === VPN,
      ),
    ).toBe(1);
    expect(w.caido.findings.map((f) => f.host)).toEqual([VPN]);
    expect(await w.s.repo.findings.pending(P1)).toEqual([]);
    expect(await w.s.repo.findings.get(P1, OTHER, "stealer_logs")).toBe(
      undefined,
    );
  });

  it("a finding that waited for its host's scope is made out of scope too once out-of-scope hosts are included", async () => {
    const w = await world(P2);
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER)), {
      ...AUTO,
      ifInScope: new Set([VPN]),
    });
    w.caido.current = P1;
    const privacy = new ProjectSwitch(w.s.repo);
    await privacy.load(P1);
    let options = { ...DEFAULT_OPTIONS, includeOutOfScope: false };
    const pending = new PendingFindings(
      w.findings,
      privacy,
      { options: () => options },
      () => false,
    );
    // Turned on after the check: the host's scope no longer matters.
    options = { ...DEFAULT_OPTIONS, includeOutOfScope: true };
    expect(await pending.drain(P1)).toBe(1);
    expect(w.caido.findings.map((f) => f.host)).toEqual([VPN]);
  });

  it("pending findings stay pending while that project is Private", async () => {
    const w = await world(P2);
    await w.findings.create(P1, plan(row(VPN, "CHECKED", STEALER, WORK)), AUTO);
    w.caido.current = P1;
    // A switch not loaded yet counts as Private.
    const notLoaded = new ProjectSwitch(w.s.repo);
    expect(
      await new PendingFindings(
        w.findings,
        notLoaded,
        {
          options: () => DEFAULT_OPTIONS,
        },
        () => true,
      ).drain(P1),
    ).toBe(0);
    const privacy = new ProjectSwitch(w.s.repo);
    await privacy.load(P1);
    await privacy.setPrivate(P1, true);
    const pending = new PendingFindings(
      w.findings,
      privacy,
      {
        options: () => DEFAULT_OPTIONS,
      },
      () => true,
    );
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
    const pending = new PendingFindings(
      w.findings,
      privacy,
      {
        options: () => options,
      },
      () => true,
    );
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
    expect(
      await over(w.s, w.caido, reopen(w.s)).drainPending(P1, inAnyScope),
    ).toBe(1);
    expect(
      w.caido.finding(key("mail.example.com", "login_page"))?.requestId,
    ).toBe(mailLogin);
  });

  it("a noted login request of another host is never taken as the login page's", async () => {
    const w = await world();
    const login = w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    // The same id in this project is another host's request, as after a project switch Caido did not tell of.
    const other = w.caido.traffic("other.example.com", "/login", {
      response: FORM_PAGE,
    });
    await w.findings.create(
      P1,
      plan(withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE)),
      { force: false, loginRequests: new Map([[VPN, other]]) },
    );
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    const shown = await w.findings.loginExchange(P1, VPN, LOGIN_PAGE, other);
    expect(shown?.request.getHost()).toBe(VPN);
  });

  it("loginExchange gives the stored login page's request and response, in the open project only", async () => {
    const w = await world();
    w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    const noted = w.caido.traffic(VPN, "/login?next=%2F", {
      response: FORM_PAGE,
    });
    const shown = await w.findings.loginExchange(P1, VPN, LOGIN_PAGE, noted);
    expect(shown?.request.getRaw().toText()).toBe(
      `GET /login?next=%2F HTTP/1.1\r\nHost: ${VPN}\r\n\r\n`,
    );
    expect(shown?.response?.getRaw().toText()).toContain('type="password"');
    // Without the id the traffic noted, the stored login page is looked up as for its finding.
    const looked = await w.findings.loginExchange(
      P1,
      VPN,
      LOGIN_PAGE,
      undefined,
    );
    expect(looked?.request.getPath()).toBe("/login");
    expect(
      await w.findings.loginExchange(
        P1,
        "mail.example.com",
        LOGIN_PAGE,
        undefined,
      ),
    ).toBeUndefined();
    w.caido.current = P2;
    const calls = w.caido.calls.length;
    expect(
      await w.findings.loginExchange(P1, VPN, LOGIN_PAGE, noted),
    ).toBeUndefined();
    expect(
      w.caido.calls.slice(calls),
      "nothing is read in another project",
    ).toEqual([]);
  });

  it("a login finding finds the stored login page when the traffic gave no id", async () => {
    const w = await world();
    // Under the login path, case ignored, but another page: "/Login/old" is the page "/Login/".
    w.caido.traffic(VPN, "/Login/old", { response: FORM_PAGE });
    const login = w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    const later = w.caido.traffic(VPN, "/after");
    const planned = plan(withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE));
    await w.findings.create(P1, planned, AUTO);
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    expect(w.caido.finding(key(VPN, "stealer_logs"))?.requestId).toBe(later);
    expect(w.caido.calls).toContain(loginQuery(VPN, "/login"));
    expect(w.s.logs).toEqual([]);
    // A pending login finding finds it too, after a reload.
    const mailLogin = w.caido.traffic("mail.example.com", "/login", {
      response: FORM_PAGE,
    });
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
    expect(
      await over(w.s, w.caido, reopen(w.s)).drainPending(P1, inAnyScope),
    ).toBe(1);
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
    expect(w.s.logs).toEqual([notStored(VPN)]);
    // Once per host in each project: another project's Caido is asked anew and says so again. (The fake holds one
    // store for every project, so the finding made in P1 is taken away first.)
    w.caido.deleteFinding(key(VPN, "login_page"));
    w.caido.current = P2;
    await w.findings.create(P2, planned, AUTO);
    expect(w.s.logs).toEqual([notStored(VPN), notStored(VPN)]);
  });

  it("a root-path login with newer traffic on the host picks the login page", async () => {
    const w = await world();
    const root: LoginPage = {
      kind: "PASSWORD_FORM",
      label: "Password form",
      path: "/",
    };
    const login = w.caido.traffic(VPN, "/", { response: FORM_PAGE });
    // A password form deeper in the site is another page.
    w.caido.traffic(VPN, "/account/login", { response: FORM_PAGE });
    w.caido.traffic(VPN, "/app");
    const newest = w.caido.traffic(VPN, "/api/items", {
      response: page(200, "application/json", "[]"),
    });
    await w.findings.create(
      P1,
      plan(withLogin(row(VPN, "CHECKED", STEALER), root)),
      AUTO,
    );
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    expect(w.caido.finding(key(VPN, "stealer_logs"))?.requestId).toBe(newest);
    expect(w.caido.calls).toContain(loginQuery(VPN, ""));
    expect(w.s.logs).toEqual([]);
  });

  it("a newer /remote/logincheck POST (FortiGate-like) is never picked", async () => {
    const w = await world();
    const forti: LoginPage = {
      kind: "KNOWN_PATH",
      label: "FortiGate SSL VPN",
      path: "/remote/login",
    };
    const login = w.caido.traffic(VPN, "/remote/login?lang=en", {
      response: page(200, "text/html", "<html></html>"),
    });
    // The form's own POST carries the tester's credentials; its path is under the product's prefix too.
    w.caido.traffic(VPN, "/remote/logincheck", {
      method: "POST",
      response: page(200, "text/html", "<html></html>"),
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), forti),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    expect(w.s.logs).toEqual([]);
  });

  it("an asset newer than the page (/login/style.css) is not picked", async () => {
    const w = await world();
    const login = w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    w.caido.traffic(VPN, "/login/style.css", {
      response: page(200, "text/css", 'input[type="password"] { color: red }'),
    });
    w.caido.traffic(VPN, "/login.js", {
      response: page(200, "application/javascript", 'f.type="password";'),
    });
    w.caido.traffic(VPN, "/loginStatus", {
      response: page(200, "text/html", "<p>signed out</p>"),
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    expect(w.s.logs).toEqual([]);
  });

  it("a candidate whose response no longer shows the login page is skipped, and the fallback is logged", async () => {
    const w = await world();
    const login = w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    // Since then the page shows the signed-in user, redirects, or got no response.
    w.caido.traffic(VPN, "/login", {
      response: page(200, "text/html", "<p>Welcome back</p>"),
    });
    w.caido.traffic(VPN, "/login", {
      response: page(302, "text/html", "", { Location: "/home" }),
    });
    w.caido.traffic(VPN, "/login", { noResponse: true });
    w.caido.traffic(VPN, "/home");
    // Those are skipped for the older one that still shows the login page.
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
    // Without that page, nothing under the path shows it: the finding shows the host's last request and says so.
    const mail = "mail.example.com";
    w.caido.traffic(mail, "/login", {
      response: page(200, "text/html", "<p>Welcome back</p>"),
    });
    w.caido.traffic(mail, "/login", {
      response: page(302, "text/html", "", { Location: "/home" }),
    });
    const mailLater = w.caido.traffic(mail, "/home");
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(mail, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.finding(key(mail, "login_page"))?.requestId).toBe(mailLater);
    expect(w.s.logs).toEqual([notStored(mail)]);
  });

  it("a candidate whose stored response cannot be read is skipped for the next one", async () => {
    const w = await world();
    const login = w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    w.caido.traffic(VPN, "/login", {
      response: { ...FORM_PAGE, unreadable: true },
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(login);
  });

  it("an HTML page that shows the login beats a newer script that shows it too", async () => {
    const w = await world();
    const basic: LoginPage = {
      kind: "HTTP_AUTH",
      label: "HTTP Basic sign-in",
      path: "/admin/",
    };
    const challenge = { "WWW-Authenticate": 'Basic realm="admin"' };
    const html = w.caido.traffic(VPN, "/admin/", {
      response: page(401, "text/html", "", challenge),
    });
    w.caido.traffic(VPN, "/admin/app.js", {
      response: page(401, "application/javascript", "", challenge),
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), basic),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(html);
    // Without an HTML one, the newest that shows it.
    const other = "mail.example.com";
    w.caido.traffic(other, "/admin/a.js", {
      response: page(401, "application/javascript", "", challenge),
    });
    const newest = w.caido.traffic(other, "/admin/b.js", {
      response: page(401, "application/javascript", "", challenge),
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(other, "CHECKED", STEALER), basic),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.finding(key(other, "login_page"))?.requestId).toBe(newest);
  });

  it("a stored page bigger than the plugin reads is not read", async () => {
    const w = await world();
    w.caido.traffic(VPN, "/login", {
      response: { ...FORM_PAGE, length: MAX_SEEN_BODY + 1 },
    });
    w.caido.traffic(VPN, "/other", {
      response: page(200, "text/html", FORM_PAGE.body, {
        "Content-Length": String(MAX_SEEN_BODY + 1),
      }),
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(w.caido.bodyReads).toBe(0);
    expect(w.s.logs).toEqual([notStored(VPN)]);
  });

  it("a pending login finding saved without its page says so instead of claiming it is not stored", async () => {
    const w = await world();
    const [planned] = planLoginFinding(
      withLogin(row(VPN, "CHECKED", STEALER), LOGIN_PAGE),
      true,
      OPTIONS,
    );
    if (planned === undefined) throw new Error("no login finding planned");
    // As a version before the page was kept wrote it.
    await w.s.repo.findings.put({
      projectId: P1,
      host: VPN,
      kind: "login_page",
      state: "pending",
      findingId: undefined,
      requestId: undefined,
      payload: { ...planned, login: undefined },
    });
    w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    const later = w.caido.traffic(VPN, "/after");
    expect(await w.findings.drainPending(P1, inAnyScope)).toBe(1);
    expect(w.caido.finding(key(VPN, "login_page"))?.requestId).toBe(later);
    expect(w.s.logs).toEqual([
      `Hirdman Radar: the saved login page finding of ${VPN} does not say which page it is, so it shows another request to the host`,
    ]);
  });

  // Ports the login lookup cases of Java BurpOrganizerTest (Burp 0.3 has no LoginLookupTest). Caido has no site map
  // apart from its history, so the site map and the history are one store here, and the item is the finding's request.
  // A Java response's MimeType.HTML is a Content-Type of text/html. Organizer's note is BurpOrganizer's, not ported.

  it("aPasswordFormIsFoundByItsBody", async () => {
    const w = await world();
    const form: LoginPage = {
      kind: "PASSWORD_FORM",
      label: "Password form",
      path: "/",
    };
    w.caido.traffic("app.example.com", "/", {
      response: page(200, "text/html", "<p>hello</p>"),
    });
    const found = w.caido.traffic("app.example.com", "/?next=1", {
      response: page(200, "text/html", '<input type="password">'),
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        organizerRow("app.example.com", form, 1, 0, 0),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(
      w.caido.finding(key("app.example.com", "login_page"))?.requestId,
    ).toBe(found);
  });

  it("fallsBackToTheNewestProxyHistoryItem", async () => {
    const w = await world();
    w.caido.traffic("mail.example.com", "/owa/", {
      response: page(200, "text/html"),
    });
    w.caido.traffic("other.example.com", "/owa/", {
      response: page(200, "text/html"),
    });
    const found = w.caido.traffic("MAIL.example.com", "/owa/auth/logon.aspx", {
      response: page(200, "text/html"),
    });
    w.caido.traffic("mail.example.com", "/owa/x.js", {
      response: page(404, "text/html"),
    });
    await w.findings.create(
      P1,
      planLoginFinding(
        organizerRow("mail.example.com", OWA, 0, 0, 2),
        true,
        OPTIONS,
      ),
      AUTO,
    );
    expect(
      w.caido.finding(key("mail.example.com", "login_page"))?.requestId,
    ).toBe(found);
  });

  // not ported: sendsTheSiteMapItemThatShowsTheLoginPageWithCountsOnly (Organizer's note and walk counts; the HTML-first rule is tested above)
  // not ported: saysWhichLoginPagesBurpHasNoItemFor (Organizer's summary line; the not-stored log line is tested above)
  // not ported: oneLookupServesManyHostsWithOneWalkOfEachStore (Burp walked each store once; Caido is asked per host with a filter)
  // not ported: unloadStopsTheSiteMapWalkAtTheNextItemAndNothingIsSent (Caido's backend has no unload event)
  // not ported: unloadStopsTheHistoryWalkAtTheNextItemAndNothingIsSent (as above)
  // not ported: the other BurpOrganizerTest cases (Burp's Organizer, which the plan does not port)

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
    expect(await w.findings.drainPending(P1, inAnyScope)).toBe(0);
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
    const vpnLogin = w.caido.traffic(VPN, "/login", { response: FORM_PAGE });
    const webLogin = w.caido.traffic("web.example.com", "/login", {
      response: FORM_PAGE,
    });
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
    const lines = [
      "Hirdman Radar: 2 findings from Caido could not be read and were left out of the counts",
      "Hirdman Radar: the project holds more findings than the plugin reads (100000), the rest were left out of the counts",
    ];
    expect(w.s.logs).toEqual(lines);
    // Each line once per session: the page reads the counts each time it opens.
    await w.findings.otherReporterCounts(["a.example.com"]);
    expect(w.s.logs).toEqual(lines);
  });

  it("a list that says it goes on but gives no cursor is logged", async () => {
    const w = await world();
    w.caido.pageSize = 1;
    w.caido.noCursor = true;
    w.caido.addFinding("a.example.com", "Other");
    w.caido.addFinding("a.example.com", "Other");
    expect(
      (await w.findings.otherReporterCounts(["a.example.com"])).get(
        "a.example.com",
      ),
    ).toBe(1);
    await w.findings.otherReporterCounts(["a.example.com"]);
    expect(w.s.logs).toEqual([
      "Hirdman Radar: Caido's list of findings said it goes on but gave no place to go on from, the rest were left out of the counts",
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
