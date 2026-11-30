import { describe, expect, it } from "vitest";

import {
  breachSource,
  DOMAIN_HISTORY_EMPTY,
  exportedLoginPage,
  historyEntry,
  historyWith,
  type HostResult,
  type LoginPage,
  check as makeCheck,
  finding as makeFinding,
  MAX_STRING,
  ResultStore,
  rowFromJson,
  rowsFromJson,
  rowsToJson,
  rowToJson,
} from "../../src/index";
import { hostsOf, load, loadInto, NOW } from "../support/project-load";
import { check, finding, T1, T2, VPN } from "../support/store-samples";

const UNREADABLE =
  "Hirdman Radar: saved results could not be read, starting empty";
const NEWER =
  "Hirdman Radar: saved results are from a newer plugin, starting empty";
const NO_CARDS = new Map();

function write(rows: readonly HostResult[]): string {
  return rowsToJson(rows, NO_CARDS, NO_CARDS);
}

function sample(): ResultStore {
  const s = new ResultStore();
  s.apply(
    "example.com",
    check(
      "vpn.example.com",
      true,
      12,
      finding("stealer_logs", "high"),
      finding("breached_db_records", "low"),
    ),
    T1,
  );
  s.apply("example.com", check("a.example.com", undefined, 0), T2);
  s.found("example.com", ["blog.example.com"]);
  s.apply("example.org", check("x.example.org", true, 0), T2);
  s.apply(
    "example.com",
    makeCheck({
      root: false,
      domain: "mail.example.com",
      hcCorpFound: 1,
      hcChecked: true,
      findings: [finding("work_accounts", "high")],
      breachSources: [
        breachSource("Collection #1", "2019-01", 2),
        breachSource("Stealer Logs", undefined, 1),
      ],
    }),
    T2,
  );
  return s;
}

const AT1 = Date.parse("2026-08-01T10:00:00Z");
const AT2 = Date.parse("2026-11-01T10:00:00Z");

const ROW = '{"host":"%s.example.com","domain":"example.com","status":"CLEAN"}';

function rowText(name: string): string {
  return ROW.replace("%s", name);
}

function rows(n: number): string {
  return Array.from({ length: n }, (_, i) => rowText(`h${i}`)).join(",");
}

const PRODUCTS: Record<string, string> = {
  gitlab: "/users/sign_in",
  jira: "/login.jsp",
  confluence: "/login.action",
  sonicwall_vpn: "/cgi-bin/welcome",
  sophos: "/userportal/",
  checkpoint_vpn: "/sslvpn/login/",
  vmware_horizon: "/portal/webclient/",
  zimbra: "/zimbra/",
};
const FEDERATED = ["entra_id", "okta", "google"];

describe("results json", () => {
  it("jsonRoundTrip", () => {
    const s = sample();
    const { store: back, errors } = load(write(s.all()));
    expect(back.all()).toEqual(s.all());
    expect(back.domains()).toEqual(s.domains());
    expect(errors).toEqual([]);
  });

  it("loginPagesAreSavedAndCheckedOnLoad", () => {
    const s = new ResultStore();
    s.found("example.com", ["a.example.com", "b.example.com", "c.example.com"]);
    s.apply(
      "example.com",
      makeCheck({
        root: false,
        domain: "c.example.com",
        stealerCount: 1,
        hcChecked: true,
      }),
      0,
    );
    s.noteLogin("a.example.com", VPN);
    s.noteLogin("c.example.com", VPN);
    const json = write(s.all());
    expect(load(json).store.host("a.example.com")!.login).toEqual(VPN);
    expect(load(json).store.host("c.example.com")!.login).toEqual(VPN);
    expect(load(json).store.host("b.example.com")!.login).toBeUndefined();
    const forged = json.replaceAll("FortiGate SSL VPN", "<img src=x>");
    const again = load(forged);
    expect(again.store.host("a.example.com")!.login).toBeUndefined();
    expect(again.errors).toEqual([]);
  });

  it("everyLoginLabelIsSavedAndRestoredInTheProjectFormat", () => {
    const s = new ResultStore();
    const paths = new Map<string, string>();
    for (const [code, path] of Object.entries(PRODUCTS)) paths.set(code, path);
    for (const code of FEDERATED) paths.set(code, "/portal/");
    paths.set("jenkins", "/login");
    const pages = new Map<string, LoginPage>();
    let i = 0;
    for (const [code, path] of paths) {
      const host = `h${i++}.example.com`;
      s.found("example.com", [host]);
      const page = exportedLoginPage(code, path, false)!;
      s.noteLogin(host, page);
      pages.set(host, page);
    }
    const { store: back, errors } = load(write(s.all()));
    for (const [host, page] of pages) {
      expect(back.host(host)!.login, page.label).toEqual(page);
    }
    expect(errors).toEqual([]);
  });

  it("emptyOrMissingLoadsEmptyQuietly", () => {
    for (const text of [undefined, "", "  \n"]) {
      const { store, errors } = load(text);
      expect(store.all()).toEqual([]);
      expect(errors).toEqual([]);
    }
  });

  it("corruptedJsonLoadsEmpty", () => {
    for (const bad of ["{", "[]", '"x"', '{"hosts":[]}', '{"v":1,"hosts":5}']) {
      const { store, errors } = load(bad);
      expect(store.all(), bad).toEqual([]);
      expect(errors, bad).toEqual([UNREADABLE]);
    }
  });

  it("savedResultsAreReadLeniently", () => {
    // On purpose: the plugin writes this itself, and a soft reader keeps old data loading. The import of foreign files is strict.
    const json =
      "{ // note\n v: 3, 'hosts': [{host: 'a.example.com', domain: 'example.com', status: 'CLEAN'}]}";
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual(["a.example.com"]);
    expect(errors).toEqual([]);
  });

  it("newerFormatLoadsEmpty", () => {
    const { store, errors } = load('{"v":4,"hosts":[]}');
    expect(store.all()).toEqual([]);
    expect(errors).toEqual([NEWER]);
  });

  it("badRowsAreSkippedAndReported", () => {
    const json = `
      {"v":1,"hosts":[
        {"host":"ok.example.com","domain":"example.com","status":"CLEAN"},
        {"host":"<img src=x>.example.com","domain":"example.com","status":"CLEAN"},
        {"host":"b.example.com","domain":"example.com","status":"PWNED"},
        {"host":"c.example.com","domain":"<b>","status":"CLEAN"},
        {"host":"d.example.com","domain":"example.com","status":"CHECKED","stealer":-5,"checked_at":"not a time"},
        7
      ]}
    `;
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual(["ok.example.com", "d.example.com"]);
    const d = store.host("d.example.com")!;
    expect(d.stealer).toBe(0);
    expect(d.checkedAt).toBeUndefined();
    expect(errors).toEqual([
      "Hirdman Radar: skipped 4 saved rows that could not be read",
    ]);
  });

  it("savedDataOverTheSizeLimitIsNotParsed", () => {
    const json = write(sample().all());
    const s = new ResultStore();
    const errors = loadInto(s, json, {
      maxChars: json.length - 1,
      maxRows: 100,
    });
    expect(s.all()).toEqual([]);
    expect(errors).toEqual([
      `Hirdman Radar: saved results are too large to load (${json.length} characters), starting empty`,
    ]);
  });

  it("rowsPastTheLimitAreNotLoaded", () => {
    const s = new ResultStore();
    s.found("example.org", ["www.example.org"]);
    const errors = loadInto(s, write(sample().all()), { maxRows: 3 });
    expect(s.all()).toHaveLength(3);
    expect(errors).toEqual([
      "Hirdman Radar: the project holds more saved rows than the plugin loads (3), the rest were left out",
    ]);
  });

  it("aRowWithAnOverlongTextIsSkipped", () => {
    const name = "n".repeat(MAX_STRING + 1);
    for (const v of [2, 3]) {
      const json =
        `{"v":${v},"hosts":[{"host":"a.example.com","domain":"example.com",` +
        `"status":"CHECKED","findings":[{"kind":"k","severity":"high","name":"${name}"}]},` +
        `{"host":"b.example.com","domain":"example.com","status":"CLEAN",` +
        `"later":"${name}"},` +
        `{"host":"c.example.com","domain":"example.com","status":"CLEAN"}],` +
        `"texts":["${name}"]}`;
      const { store, errors } = load(json);
      expect(hostsOf(store), `v${v}`).toEqual(["c.example.com"]);
      expect(errors, `v${v}`).toEqual([
        "Hirdman Radar: skipped 2 saved rows that could not be read",
      ]);
    }
  });

  it("writesFormat3WithAHeaderForTheDomain", () => {
    const json = write(sample().domain("example.org"));
    expect(
      json.startsWith(
        '{"v":3,"header":{},"texts":[],"hosts":[{"host":"x.example.org"',
      ),
      json,
    ).toBe(true);
  });

  it("theHistoryIsSavedInTheHeaderAndReadBack", () => {
    const h = historyWith(
      historyWith(
        DOMAIN_HISTORY_EMPTY,
        historyEntry(AT1, 5, 2, 1, 4, 1, 2, 30),
      ),
      historyEntry(AT2, 6, 3, 1, 9, 2, 2, 31),
    );
    const json = rowsToJson(
      sample().domain("example.org"),
      NO_CARDS,
      new Map([["example.org", h]]),
    );
    expect(json).toContain(
      '"history":[{"at":"2026-08-01T10:00:00Z","hosts":5,"leaks":2,"high":1,"stealer":4,' +
        '"work":1,"personal":2,"db_records":30}',
    );
    const { store } = load(json);
    expect(store.history("example.org")).toEqual(h);
    expect(store.card("example.org")).toBeUndefined();
  });

  it("aBlockWithoutAHistoryLoadsWithoutOne", () => {
    const json = write(sample().domain("example.org"));
    expect(load(json).store.history("example.org").entries).toEqual([]);
  });

  it("anEntryThatIsNoCheckIsSkippedAndOnlyTheLastTwentyLoad", () => {
    let entries =
      '1,{"at":"nope","hosts":1,"leaks":1,"high":0,"stealer":1,"work":0,' +
      '"personal":0,"db_records":0},{"at":"2026-08-01T10:00:00Z","hosts":-1}';
    for (let i = 0; i < 25; i++) {
      const day = String(i + 1).padStart(2, "0");
      entries +=
        `,{"at":"2026-08-${day}T10:00:00Z","hosts":1,"leaks":1,` +
        `"high":0,"stealer":${i},"work":0,"personal":0,"db_records":0,"x":1}`;
    }
    const json =
      `{"v":3,"header":{"domain":"example.com","history":[${entries}]},"hosts":[{"host":"a.example.com",` +
      `"domain":"example.com","status":"CLEAN"}]}`;
    const { store, errors } = load(json);
    const e = store.history("example.com").entries;
    expect(e).toHaveLength(20);
    expect(e[0]!.stealer).toBe(5);
    expect(e[19]!.stealer).toBe(24);
    expect(errors).toEqual([]);
  });

  it("format3SkipsFieldsItDoesNotKnow", () => {
    const json = `
      {"v":3,"header":{"card":{"owner":"x"},"history":[1,2]},"later":[{"a":1}],"texts":[],"hosts":[
        {"host":"a.example.com","domain":"example.com","status":"CHECKED","stealer":2,"priority":"high",
         "triage":{"state":"done","note":"n"},"findings":[{"kind":"stealer_logs","name":"N","extra":true}],
         "sources":[{"name":"S","count":1,"extra":"x"}],"previous":{"stealer":1,"checked_at":"2026-11-17T10:00:00Z",
         "extra":5}},
        {"host":"b.example.com","domain":"example.com","status":"CLEAN","root_db":{"records":3}}
      ]}
    `;
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual(["a.example.com", "b.example.com"]);
    const a = store.host("a.example.com")!;
    expect(a.stealer).toBe(2);
    expect(a.findings[0]!.name).toBe("N");
    expect(a.sources[0]!.name).toBe("S");
    expect(a.previous!.stealer).toBe(1);
    expect(errors).toEqual([]);
  });

  it("format3ToleratesAHeaderOfAnotherShape", () => {
    for (const header of ["5", "null", "[]", '"x"']) {
      const json =
        `{"v":3,"header":${header},"hosts":[{"host":"a.example.com","domain":"example.com",` +
        `"status":"CLEAN"}]}`;
      const { store, errors } = load(json);
      expect(store.all(), header).toHaveLength(1);
      expect(errors, header).toEqual([]);
    }
  });

  it("format3ShowsARowWithAnUnknownStatusAsNotCheckedYet", () => {
    const json = `
      {"v":3,"hosts":[
        {"host":"a.example.com","domain":"example.com","status":"QUEUED","stealer":7,"db_records":3,
         "findings":[{"kind":"stealer_logs","name":"N"}],"checked_at":"2026-11-17T10:00:00Z",
         "previous":{"stealer":1,"checked_at":"2026-11-16T10:00:00Z"},"replayed":true},
        {"host":"b.example.com","domain":"example.com","status":"CLEAN"},
        {"host":"c.example.com","domain":"example.com","status":7}
      ]}
    `;
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual([
      "a.example.com",
      "b.example.com",
      "c.example.com",
    ]);
    const a = store.host("a.example.com")!;
    expect(a.status).toBe("FOUND");
    expect(a.stealer).toBe(0);
    expect(a.dbRecords).toBe(0);
    expect(a.findings).toEqual([]);
    expect(a.previous).toBeUndefined();
    expect(a.replayed).toBe(false);
    expect(store.host("c.example.com")!.status).toBe("FOUND");
    expect(store.host("b.example.com")!.status).toBe("CLEAN");
    expect(errors).toEqual([]);
  });

  it("format3StillSkipsARowWithoutAStatusOrAValidHost", () => {
    const json = `
      {"v":3,"hosts":[
        {"host":"a.example.com","domain":"example.com"},
        {"host":"b.example.com","domain":"example.com","status":{"name":"CLEAN"}},
        {"host":"<b>","domain":"example.com","status":"QUEUED"},
        {"host":"x.example.org","domain":"example.com","status":"QUEUED"},
        {"host":"ok.example.com","domain":"example.com","status":"QUEUED"}
      ]}
    `;
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual(["ok.example.com"]);
    expect(errors).toEqual([
      "Hirdman Radar: skipped 4 saved rows that could not be read",
    ]);
  });

  it("writesTheGivenRowsOnly", () => {
    const s = sample();
    const { store: back } = load(write(s.domain("example.org")));
    expect(back.all()).toEqual(s.domain("example.org"));
  });

  it("oddVersionNumbersAreUnreadable", () => {
    for (const v of ["1e99999", "1.9", "4294967297", "-1", "1E0"]) {
      const { store, errors } = load(`{"v":${v},"hosts":[]}`);
      expect(store.all(), v).toEqual([]);
      expect(errors, v).toEqual([UNREADABLE]);
    }
  });

  it("textsEveryFindingOfAKindRepeatsAreSavedOnce", () => {
    const background = `<p>${"Why this matters. ".repeat(40)}</p>`;
    const remediation = `<p>${"What to do. ".repeat(20)}</p>`;
    const s = new ResultStore();
    for (const host of ["a.example.com", "b.example.com", "c.example.com"]) {
      const f = makeFinding({
        kind: "stealer_logs",
        severity: "high",
        confidence: "tentative",
        name: "Stealer",
        detail: `<p>${host}</p>`,
        background,
        remediation,
      });
      s.apply(
        "example.com",
        makeCheck({
          root: false,
          domain: host,
          stealerCount: 1,
          hcChecked: true,
          findings: [f],
        }),
        T1,
      );
    }
    const json = write(s.all());
    expect(json).toContain('"v":3');
    expect(json.split(background)).toHaveLength(2);
    expect(json.split(remediation)).toHaveLength(2);
    const { store, errors } = load(json);
    expect(store.all()).toEqual(s.all());
    expect(errors).toEqual([]);
  });

  it("replayAndReviewAreSavedAndOlderRowsLoadWithout", () => {
    const s = new ResultStore();
    const f = makeFinding({
      kind: "stealer_logs",
      severity: "high",
      confidence: "tentative",
      name: "N",
      detail: "<p>d</p>",
      background: "<p>b</p>",
      remediation: "<p>r</p>",
      review: "A full review shows more.",
    });
    s.apply(
      "example.com",
      makeCheck({
        root: false,
        domain: "vpn.example.com",
        stealerCount: 1,
        hcChecked: true,
        findings: [f, f],
        scannedAt: "2026-11-17T08:30:00Z",
        replayed: true,
      }),
      T2,
    );
    const json = write(s.all());
    expect(json.split("A full review shows more")).toHaveLength(2);
    const { store, errors } = load(json);
    const back = store.host("vpn.example.com")!;
    expect(back).toEqual(s.host("vpn.example.com"));
    expect(back.replayed).toBe(true);
    expect(back.findings[0]!.review).toBe("A full review shows more.");
    expect(errors).toEqual([]);
    const plain = write(sample().all());
    expect(plain.includes("replayed") || plain.includes("review")).toBe(false);
  });

  it("resultsSavedByTheFirstFormatStillLoad", () => {
    const json = `
      {"v":1,"hosts":[{"host":"vpn.example.com","domain":"example.com","status":"CHECKED","stealer":2,
        "findings":[{"kind":"stealer_logs","severity":"high","confidence":"tentative","name":"N",
          "detail":"<p>d</p>","background":"<p>b</p>","remediation":"<p>r</p>"}],
        "checked_at":"2026-11-17T10:00:00Z"}]}
    `;
    const { store, errors } = load(json);
    const r = store.host("vpn.example.com")!;
    expect(r.findings).toEqual([
      makeFinding({
        kind: "stealer_logs",
        severity: "high",
        confidence: "tentative",
        name: "N",
        detail: "<p>d</p>",
        background: "<p>b</p>",
        remediation: "<p>r</p>",
      }),
    ]);
    expect(r.stealer).toBe(2);
    expect(errors).toEqual([]);
  });

  it("aTextNumberOutsideTheTableLoadsAsNoText", () => {
    const json = `
      {"v":2,"texts":["<p>b</p>",5],"hosts":[{"host":"vpn.example.com","domain":"example.com","status":"CHECKED",
        "findings":[{"kind":"stealer_logs","name":"N","background":0,"remediation":2},
                    {"kind":"work_accounts","name":"W","background":1,"remediation":1.5},
                    {"kind":"personal_accounts","name":"P","background":-1,"remediation":{}}]}]}
    `;
    const { store, errors } = load(json);
    const fs = store.host("vpn.example.com")!.findings;
    expect(fs[0]!.background).toBe("<p>b</p>");
    expect(fs[0]!.remediation).toBeUndefined();
    for (const f of fs.slice(1, 3)) {
      expect(f.background, f.kind).toBeUndefined();
      expect(f.remediation, f.kind).toBeUndefined();
    }
    expect(errors).toEqual([]);
  });

  it("breachSourcesAreSaved", () => {
    const json = write(sample().all());
    expect(json).toContain(
      '"sources":[{"name":"Collection #1","date":"2019-01","count":2}',
    );
    const back = load(json).store.host("mail.example.com")!;
    expect(back.sources[0]!.date).toBe("2019-01");
  });

  it("aRowOutsideItsDomainIsSkippedAndACheckTimeInTheFutureIsBroughtToNow", () => {
    const soon = new Date(Math.floor((NOW + 2 * 60_000) / 1000) * 1000);
    const hour = new Date(NOW + 3_600_000);
    const json = `
      {"v":1,"hosts":[
        {"host":"x.example.org","domain":"example.com","status":"CLEAN"},
        {"host":"example.com.evil.example.org","domain":"example.com","status":"CLEAN"},
        {"host":"a.example.com","domain":"example.com","status":"CLEAN","checked_at":"2999-01-01T00:00:00Z"},
        {"host":"b.example.com","domain":"example.com","status":"CLEAN","checked_at":"2020-01-01T00:00:00Z"},
        {"host":"example.com","domain":"example.com","status":"CLEAN","checked_at":"${hour.toISOString()}"},
        {"host":"c.example.com","domain":"example.com","status":"CLEAN","checked_at":"${soon.toISOString()}"}
      ]}
    `;
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual([
      "a.example.com",
      "b.example.com",
      "example.com",
      "c.example.com",
    ]);
    expect(
      store.host("a.example.com")!.checkedAt,
      "a check time far ahead becomes now",
    ).toBe(NOW);
    expect(store.host("b.example.com")!.checkedAt).toBe(
      Date.parse("2020-01-01T00:00:00Z"),
    );
    expect(store.host("example.com")!.checkedAt).toBe(NOW);
    // A clock a few minutes ahead is left as it is.
    expect(store.host("c.example.com")!.checkedAt).toBe(soon.getTime());
    expect(errors).toEqual([
      "Hirdman Radar: skipped 2 saved rows that could not be read",
    ]);
  });

  it("theLimitsThemselvesStillLoad", () => {
    const json = write(sample().all());
    const n = sample().all().length;
    const { store, errors } = load(json, { maxChars: json.length, maxRows: n });
    expect(store.all()).toHaveLength(n);
    expect(errors).toEqual([]);
  });

  it("aTextOfExactlyTheStringLimitIsKept", () => {
    const name = "n".repeat(MAX_STRING);
    const json =
      '{"v":3,"hosts":[{"host":"a.example.com","domain":"example.com","status":"CHECKED",' +
      `"findings":[{"kind":"k","severity":"high","name":"${name}","background":0}],` +
      `"${name}":1}],"texts":["${name}"]}`;
    const { store, errors } = load(json);
    const a = store.host("a.example.com")!;
    // The finding cuts its texts to 10,000 characters; the 20,000 saved ones were read, not dropped.
    expect(a.findings[0]!.background).toBe("n".repeat(10_000));
    expect(errors).toEqual([]);
  });

  it("anOldRowWithRepeatedKindsLoadsWithOneFindingPerKind", () => {
    const json =
      '{"v":3,"hosts":[{"host":"a.example.com","domain":"example.com","status":"CHECKED",' +
      '"findings":[{"kind":"stealer_logs","severity":"high","name":"First"},' +
      '{"kind":"stealer_logs","severity":"low","name":"Again"},' +
      '{"kind":"work_accounts","severity":"high","name":"Work"}]}]}';
    const { store, errors } = load(json);
    expect(store.host("a.example.com")!.findings.map((f) => f.name)).toEqual([
      "First",
      "Work",
    ]);
    expect(errors).toEqual([]);
  });

  it("anUnknownFieldNameOverTheStringLimitSkipsTheRow", () => {
    const key = "k".repeat(MAX_STRING + 1);
    const json =
      '{"v":3,"hosts":[{"host":"a.example.com","domain":"example.com","status":"CLEAN",' +
      `"${key}":1}]}`;
    const { store, errors } = load(json);
    expect(store.all()).toEqual([]);
    expect(errors).toEqual([
      "Hirdman Radar: skipped 1 saved rows that could not be read",
    ]);
  });

  it("aBlockCutShortAddsNoRowAtAll", () => {
    // Rows are kept until the whole block has been read: a cut block loads nothing, as before.
    const cuts = [
      `{"v":3,"texts":[],"hosts":[${rows(3)}`,
      `{"v":3,"texts":[],"hosts":[${rows(3)}]`,
      `{"v":3,"texts":[],"hosts":[${rows(3)},{"host":"x.exa`,
      `{"v":3,"texts":[],"hosts":[${rows(3)}]} x`,
    ];
    for (const cut of cuts) {
      const s = new ResultStore();
      s.found("example.org", ["a.example.org"]);
      const errors = loadInto(s, cut);
      expect(hostsOf(s), cut).toEqual(["a.example.org"]);
      expect(errors, cut).toEqual([UNREADABLE]);
    }
  });

  it("readingStopsAtTheRowLimitWithoutReadingTheRest", () => {
    // Past the limit nothing more is parsed, so even a broken tail is not reached.
    const json = `{"v":3,"texts":[],"hosts":[${rows(5)},{broken`;
    const s = new ResultStore();
    const errors = loadInto(s, json, { maxRows: 3 });
    expect(hostsOf(s)).toEqual([
      "h0.example.com",
      "h1.example.com",
      "h2.example.com",
    ]);
    expect(errors).toEqual([
      "Hirdman Radar: the project holds more saved rows than the plugin loads (3), the rest were left out",
    ]);
  });

  it("fieldsLoadInAnyOrder", () => {
    const json =
      '{"hosts":[{"host":"a.example.com","domain":"example.com","status":"CHECKED",' +
      '"findings":[{"kind":"stealer_logs","name":"N","background":1}]},' +
      '{"host":"b.example.com","domain":"example.com","status":"QUEUED"}],' +
      '"later":{"x":[1,2]},"texts":["<p>a</p>","<p>b</p>"],"header":{},"v":3}';
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual(["a.example.com", "b.example.com"]);
    expect(store.host("a.example.com")!.findings[0]!.background).toBe(
      "<p>b</p>",
    );
    // Read as format 3 although "v" came last: the unknown status loads as Not checked yet.
    expect(store.host("b.example.com")!.status).toBe("FOUND");
    expect(errors).toEqual([]);
  });

  it("aVersionOrTextsAfterTheRowsReadThemAgain", () => {
    // The plugin writes v, texts, hosts; a second "texts" after the rows is the one that counts, as in any JSON reader.
    const json =
      '{"v":2,"texts":["old"],"hosts":[{"host":"a.example.com","domain":"example.com",' +
      '"status":"CHECKED","findings":[{"kind":"k","name":"N","background":0}]},' +
      '{"host":"b.example.com","domain":"example.com","status":"QUEUED"}],' +
      '"texts":["new"],"v":3}';
    const { store, errors } = load(json);
    expect(store.host("a.example.com")!.findings[0]!.background).toBe("new");
    expect(store.host("b.example.com")!.status).toBe("FOUND");
    expect(errors).toEqual([]);
  });

  it("theLastHostsListCounts", () => {
    const json = `{"v":3,"texts":[],"hosts":[${rowText("first")}],"hosts":[${rowText("last")}]}`;
    expect(hostsOf(load(json).store)).toEqual(["last.example.com"]);
    const notList = `{"v":3,"texts":[],"hosts":[${rowText("first")}],"hosts":5}`;
    const { store, errors } = load(notList);
    expect(store.all()).toEqual([]);
    expect(errors).toEqual([UNREADABLE]);
  });

  it("aNewerBlockIsNotReadWhereverItsVersionStands", () => {
    for (const json of [
      `{"v":4,"hosts":[${rows(2)}]}`,
      `{"hosts":[${rows(2)}],"v":4}`,
    ]) {
      const { store, errors } = load(json);
      expect(store.all(), json).toEqual([]);
      expect(errors, json).toEqual([NEWER]);
    }
  });

  it("longTextsOutsideTheRowsDoNotMatter", () => {
    const name = "n".repeat(MAX_STRING + 1);
    const json = `{"v":3,"note":"${name}","header":{"${name}":1},"hosts":[${rows(1)}]}`;
    const { store, errors } = load(json);
    expect(hostsOf(store)).toEqual(["h0.example.com"]);
    expect(errors).toEqual([]);
  });

  it("aRowNestedTooDeeplyMakesTheBlockUnreadable", () => {
    // The JSON reader stops at a nesting depth of 255, so a forged row cannot exhaust the stack.
    const deep = "[".repeat(300) + "]".repeat(300);
    const json = `{"v":3,"texts":[],"hosts":[${rows(1)},{"host":"a.example.com","x":${deep}}]}`;
    const { store, errors } = load(json);
    expect(store.all()).toEqual([]);
    expect(errors).toEqual([UNREADABLE]);
  });
});

// Not from Burp: the single-row codec the SQLite store of Task 16 keeps per row.
describe("single rows", () => {
  it("everyRowOfTheSampleRoundTripsOnItsOwn", () => {
    for (const r of sample().all()) {
      expect(rowFromJson(rowToJson(r), NOW), r.host).toEqual(r);
    }
  });

  it("aRowCarriesItsFindingTextsInline", () => {
    const r = sample().host("vpn.example.com")!;
    const json = rowToJson(r);
    expect(json).toContain('"background":"<p>b</p>"');
    expect(json).not.toContain('"texts"');
  });

  it("anUnreadableRowIsUndefined", () => {
    for (const bad of ["", "{", "[]", "7", '{"host":"<b>","domain":"x"}']) {
      expect(rowFromJson(bad, NOW), bad).toBeUndefined();
    }
  });

  it("theBlockReaderGivesTheSameRowsAsTheCodecOfOneRow", () => {
    const rowsOfSample = sample().all();
    const block = rowsFromJson(write(rowsOfSample), NOW);
    expect(block.rows).toEqual(rowsOfSample);
  });
});
