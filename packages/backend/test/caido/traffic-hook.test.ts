/* eslint-disable compat/compat -- tests run in Node */
import { performance } from "node:perf_hooks";

import {
  DEFAULT_OPTIONS,
  HIGHLIGHT_HIGH,
  HIGHLIGHT_MEDIUM,
  type HostResult,
  type LoginPage,
  type Options,
  ResultStore,
  type TrafficCheck,
} from "core";
import { describe, expect, it } from "vitest";

import { TestClock } from "../../../core/test/fakes/test-clock";
import { check, finding, FORM } from "../../../core/test/support/store-samples";
import { HistoryMarks } from "../../src/caido/history";
import {
  installTrafficHook,
  MAX_WAITING_STEPS,
  STEPS_PER_TICK,
} from "../../src/caido/traffic-hook";
import { FakeTrafficSdk, type TrafficSpec } from "../fakes/fake-traffic-sdk";

// Ports the Caido side of Java's TrafficWatcherTest and ProxyHighlightTest; the decisions themselves are core's and are
// tested in core/test/traffic.
//
// not ported: aRequestThatCannotBeReadStillPassesAndIsLoggedOnce (Burp's HttpRequestToBeSent and its toolSource; a
// response whose reading throws is covered by "odd responses never throw")
// not ported: aFailedDrainIsLoggedAndTheWatcherGoesOn, aDrainThatKeepsFailingIsLoggedOnceThenEveryTenMinutesAndItsEndOnce
// (Java's drain failed in its store lookup, through RepeatedFailure; here a batch that fails is logged, see "a batch that
// fails reaches the plugin log and the next one still comes")
// not ported: everyHostBurpSendsToIsReportedExceptTheExtensions (Burp's ToolType; Caido's hook sees proxied traffic only,
// and every host is reported, see "every response's host is reported for the Traffic column")
// not ported: aResponseThatCannotBeReadPassesAndIsLoggedOnce, responsesToTheBrowserPassUnchanged (Montoya's annotations
// and handler return values; Caido's hook cannot change a response and the colour step reads only the request id)

const T0 = Date.parse("2026-11-17T12:00:00Z");
const HOUR = 60 * 60_000;
const MIN = 60_000;
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const GREEN = "var(--c-highlight-color-green)";
const PASSWORD_PAGE = "<form><input type=password name=p></form>";

interface Logged {
  readonly message: string;
  readonly cause: unknown;
}

interface Login {
  readonly host: string;
  readonly page: LoginPage;
  readonly requestId: string;
}

/** A macrotask: every microtask queued before it has run. */
function macrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(o: Partial<Options> = {}) {
  const clock = new TestClock(T0);
  const fake = new FakeTrafficSdk(P1);
  const stores = new Map<string, ResultStore>();
  const storeFor = (id: string): ResultStore => {
    let s = stores.get(id);
    if (s === undefined) {
      s = new ResultStore();
      stores.set(id, s);
    }
    return s;
  };
  const state = {
    options: { ...DEFAULT_OPTIONS, ...o },
    private: new Set<string>(),
    inScope: (_host: string): boolean => true,
    /** When set, the scope answer comes from here instead of `inScope`. */
    scopeAnswer: undefined as ((host: string) => Promise<boolean>) | undefined,
    onHost: (_projectId: string, _host: string): void => undefined,
    queue: (hosts: readonly string[], projectId: string): TrafficCheck => {
      queued.push({ hosts: [...hosts], projectId });
      return { state: "WAITING", hosts: [...hosts] };
    },
  };
  const queued: { hosts: string[]; projectId: string }[] = [];
  const logs: Logged[] = [];
  const logins: Login[] = [];
  const harvests: { domain: string; hosts: string[] }[] = [];
  const hostsSeen: string[] = [];
  let scopeAsked = 0;
  const hook = installTrafficHook(fake.sdk, {
    storeFor,
    currentProjectId: () => fake.current,
    options: () => state.options,
    isPrivate: (id) => state.private.has(id),
    inScope: (req) => {
      scopeAsked++;
      const host = req.getHost();
      return state.scopeAnswer?.(host) ?? Promise.resolve(state.inScope(host));
    },
    queue: { checkFromTraffic: (hosts, id) => state.queue(hosts, id) },
    onLogin: (host, page, requestId) => logins.push({ host, page, requestId }),
    onHarvest: (domain, hosts) => harvests.push({ domain, hosts }),
    onHost: (projectId, host) => {
      hostsSeen.push(`${projectId} ${host}`);
      state.onHost(projectId, host);
    },
    log: (message, cause) => logs.push({ message, cause }),
    clock,
  });
  return {
    clock,
    fake,
    hook,
    state,
    queued,
    logs,
    logins,
    harvests,
    hostsSeen,
    store: (id = P1) => storeFor(id),
    scopeAsked: () => scopeAsked,
    deliver: (spec: TrafficSpec = {}) => fake.deliver(spec),
    /** Lets the queued work run to its end, tick after tick. */
    drain: async () => {
      for (let i = 0; i < 20; i++) {
        await macrotask();
        await clock.advance(0);
      }
    },
  };
}

/**
 * A checked row of example.com, as Java's checked(host, severity, stealer, work, personal): `severity` gives the risk,
 * undefined a clean host; `at` is when it was checked.
 */
function checked(
  store: ResultStore,
  host: string,
  severity: string | undefined,
  stealer = 1,
  o: { work?: number; personal?: number; at?: number } = {},
): HostResult {
  const c = check(
    host,
    true,
    stealer,
    ...(severity === undefined ? [] : [finding("k", severity)]),
  );
  const r = store.apply(
    "example.com",
    { ...c, hcCorpFound: o.work ?? 0, hcOriginFound: o.personal ?? 0 },
    o.at ?? T0,
  );
  if (r === undefined) throw new Error("no row");
  return r;
}

function messages(logs: readonly Logged[]): string[] {
  return logs.map((l) => l.message);
}

describe("installTrafficHook", () => {
  it("odd responses never throw", async () => {
    const s = setup({ watchTraffic: true, highlight: true, harvest: true });
    checked(s.store(), "a.example.com", "high");
    const binary = Uint8Array.from({ length: 4096 }, (_, i) => (i * 37) % 256);
    const invalidUtf8 = Uint8Array.from([
      0x3c, 0x70, 0x3e, 0xff, 0xfe, 0xc3, 0x28, 0xa0, 0xa1, 0xe2, 0x28, 0xa1,
      0xf0, 0x28, 0x8c, 0x28, 0x20, 0x61, 0x2e, 0x65, 0x78, 0x61, 0x6d, 0x70,
      0x6c, 0x65, 0x2e, 0x63, 0x6f, 0x6d,
    ]);
    const odd: TrafficSpec[] = [
      { contentType: "text/html", noBody: true },
      { contentType: "application/octet-stream", body: binary },
      { contentType: "text/html; charset=utf-8", body: invalidUtf8 },
      { contentType: "text/html", body: binary },
      { body: PASSWORD_PAGE },
      { host: "[::1]", contentType: "text/html", body: PASSWORD_PAGE },
      { host: "", contentType: "text/html", body: PASSWORD_PAGE },
      { contentType: "text/html", bodyThrows: true },
      { status: 0, contentType: "text/html", path: "" },
    ];
    for (const spec of odd) {
      expect(() => s.deliver(spec)).not.toThrow();
    }
    // A 9 MB body is not read at all, whatever it states.
    const before = s.fake.rawReads;
    expect(() =>
      s.deliver({
        contentType: "text/html",
        body: PASSWORD_PAGE,
        bodyLength: 9 * 1024 * 1024,
      }),
    ).not.toThrow();
    expect(s.fake.rawReads).toBe(before);
    await s.drain();
    await s.clock.advance(MIN);
    await s.drain();
    // Only the getBody that throws is logged, once, with its cause.
    expect(messages(s.logs)).toEqual([
      "Hirdman Radar: login page check skipped a response",
    ]);
    expect((s.logs[0]?.cause as Error).message).toBe("broken getBody");
    expect(s.hook.stats().responses).toBe(odd.length + 1);
  });

  it("1500 responses cost under 50 ms of handler time", async () => {
    // The handler alone is timed, with performance.now() around each call; the queued work runs after it. Three rounds,
    // each with fresh stores, and the best one counts: the first pays for the JIT and a busy test machine slows any.
    const rounds: number[] = [];
    for (let round = 0; round < 3; round++) {
      const s = setup({ watchTraffic: true, highlight: true, harvest: true });
      const store = s.store();
      const hosts: string[] = [];
      for (let i = 0; i < 20; i++) {
        const host = `h${String(i)}.example.com`;
        hosts.push(host);
        checked(store, host, ["high", "medium", "low", undefined][i % 4]);
      }
      hosts.push("other.example.org", "cdn.example.net");
      const page =
        "<html><head><link href=https://static.example.com/a.css></head><body>" +
        "<a href=https://new1.example.com/x>x</a>".repeat(10) +
        "x".repeat(1000) +
        "</body></html>";
      const kinds: TrafficSpec[] = [
        { contentType: "text/html", body: page },
        { contentType: "application/json", body: '{"a":"b.example.com"}' },
        {
          contentType: "image/png",
          body: Uint8Array.from({ length: 2048 }, (_, i) => i % 256),
        },
        { contentType: "text/css", body: "body{color:red}".repeat(20) },
      ];
      const pairs = Array.from({ length: 1500 }, (_, i) =>
        s.fake.pair({
          ...kinds[i % kinds.length],
          host: hosts[i % hosts.length],
          path: `/p${String(i % 7)}`,
          headers: { Location: "https://redirect.example.com/" },
        }),
      );
      const handler = s.fake.hook();
      const caido = s.fake.caido();
      let ms = 0;
      for (const p of pairs) {
        const start = performance.now();
        void handler(caido, p.request, p.response);
        ms += performance.now() - start;
      }
      rounds.push(ms);
      expect(s.hook.stats().responses).toBe(1500);
      await s.drain();
    }
    const best = Math.min(...rounds);
    expect(
      best,
      `handler ms per round: ${rounds.map((r) => r.toFixed(1)).join(", ")}`,
    ).toBeLessThan(50);
  });

  it("reads the body only for HTML on a known host without a login page", () => {
    // Harvest is off: it has a body rule of its own (any text type, any host), tested in core.
    const s = setup({ harvest: false });
    const store = s.store();
    store.found("example.com", ["a.example.com", "b.example.com"]);
    store.noteLogin("b.example.com", FORM);
    const reads = (spec: TrafficSpec): number => {
      const before = s.fake.bodyCalls + s.fake.rawReads;
      s.deliver(spec);
      return s.fake.bodyCalls + s.fake.rawReads - before;
    };
    expect(reads({ contentType: "text/html", body: "<p>hi</p>" })).toBe(2);
    expect(reads({ contentType: "application/json", body: "{}" })).toBe(0);
    expect(reads({ body: "<p>hi</p>" })).toBe(0);
    expect(
      reads({
        host: "x.example.org",
        contentType: "text/html",
        body: PASSWORD_PAGE,
      }),
    ).toBe(0);
    expect(
      reads({
        host: "b.example.com",
        contentType: "text/html",
        body: PASSWORD_PAGE,
      }),
    ).toBe(0);
    const form = s.fake.pair({
      contentType: "text/html",
      body: PASSWORD_PAGE,
      path: "/signin",
    });
    s.fake.deliverPair(form);
    expect(s.logins).toEqual([
      {
        host: "a.example.com",
        page: {
          kind: "PASSWORD_FORM",
          label: "Password form",
          path: "/signin",
        },
        requestId: form.id,
      },
    ]);
    // Its login page is known now: the next page of the host is not read.
    expect(reads({ contentType: "text/html", body: PASSWORD_PAGE })).toBe(0);
  });

  it("traffic check sends nothing in a Private project", async () => {
    const s = setup({ watchTraffic: true });
    s.state.private.add(P1);
    s.deliver({ host: "a.example.com" });
    s.deliver({ host: "b.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    await s.drain();
    expect(s.scopeAsked()).toBe(0);
    expect(s.queued).toEqual([]);
    // Hosts noted before Private was ticked are dropped at the next tick, and do not come back when it is unticked.
    s.state.private.clear();
    s.deliver({ host: "a.example.com" });
    await s.drain();
    expect(s.scopeAsked()).toBe(1);
    s.state.private.add(P1);
    await s.clock.advance(MIN);
    s.state.private.clear();
    await s.clock.advance(MIN);
    await s.drain();
    expect(s.queued).toEqual([]);
  });

  it("traffic check queues only in-scope hosts, in 60 s batches, skipping hosts checked in the last 24 h", async () => {
    const s = setup({ watchTraffic: true });
    checked(s.store(), "c.example.com", undefined, 0, { at: T0 - 23 * HOUR });
    checked(s.store(), "d.example.com", undefined, 0, { at: T0 - 25 * HOUR });
    s.state.inScope = (host) => host !== "b.example.com";
    for (const host of [
      "a.example.com",
      "b.example.com",
      "c.example.com",
      "d.example.com",
      "a.example.com",
      // The radar server's own host is never sent to it.
      "scan.hirdman.pro",
    ]) {
      s.deliver({ host });
    }
    await s.drain();
    // One scope test per host: the second response of a.example.com came while its test was queued.
    expect(s.scopeAsked()).toBe(5);
    await s.clock.advance(59_000);
    expect(s.queued).toEqual([]);
    await s.clock.advance(1000);
    expect(s.queued).toEqual([
      { hosts: ["a.example.com", "d.example.com"], projectId: P1 },
    ]);
    // A host batched within the day is not batched again.
    s.deliver({ host: "a.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.queued).toHaveLength(1);
  });

  it("highlight never overwrites a user colour and only colours High and Medium", async () => {
    const s = setup({ highlight: true });
    const store = s.store();
    checked(store, "vpn.example.com", "high", 12);
    checked(store, "mail.example.com", "medium", 0, { personal: 1 });
    checked(store, "low.example.com", "low", 0);
    checked(store, "clean.example.com", undefined, 0);
    store.found("example.com", ["found.example.com"]);
    const vpn = s.deliver({ host: "vpn.example.com" });
    const mine = s.deliver({ host: "vpn.example.com", color: GREEN });
    const reset = s.deliver({ host: "VPN.example.com", color: "transparent" });
    const mail = s.deliver({ host: "mail.example.com" });
    // The user colours this one after it came in, before the plugin's turn.
    const late = s.deliver({ host: "vpn.example.com" });
    s.fake.colors.set(late.id, "#123456");
    for (const host of [
      "low.example.com",
      "clean.example.com",
      "found.example.com",
      "other.example.org",
    ]) {
      s.deliver({ host });
    }
    await s.drain();
    expect(s.fake.writes).toEqual([
      { id: vpn.id, color: HIGHLIGHT_HIGH },
      { id: reset.id, color: HIGHLIGHT_HIGH },
      { id: mail.id, color: HIGHLIGHT_MEDIUM },
    ]);
    expect(s.fake.colors.get(mine.id)).toBe(GREEN);
    expect(s.fake.colors.get(late.id)).toBe("#123456");
    expect(s.logs).toEqual([]);
  });

  it("highlight is off by default", async () => {
    expect(DEFAULT_OPTIONS.highlight).toBe(false);
    const s = setup();
    checked(s.store(), "vpn.example.com", "high", 12);
    s.deliver({ host: "vpn.example.com" });
    await s.drain();
    expect(s.fake.calls).toEqual([]);
  });

  it("offLeavesEverythingAlone", async () => {
    const s = setup({ highlight: false, watchTraffic: true, harvest: true });
    checked(s.store(), "vpn.example.com", "high", 12, { work: 0, personal: 0 });
    const p = s.deliver({ host: "vpn.example.com" });
    await s.drain();
    expect(s.fake.writes).toEqual([]);
    expect(s.fake.colors.get(p.id)).toBe("");
  });

  it("a colour is written only while the response's project is current", async () => {
    const s = setup({ highlight: true });
    checked(s.store(P1), "vpn.example.com", "high");
    checked(s.store(P2), "vpn.example.com", "high");
    // Switched before the queued colour ran: nothing is read or written.
    s.deliver({ host: "vpn.example.com" });
    s.fake.switchProject(P2);
    await s.drain();
    expect(s.fake.calls).toEqual([]);
    // Switched between the read of the colour and its write: nothing is written.
    const p = s.deliver({ host: "vpn.example.com" });
    s.fake.duringRead = () => {
      s.fake.current = P1;
    };
    await s.drain();
    expect(s.fake.calls).toEqual([`read ${p.id}`]);
    expect(s.fake.writes).toEqual([]);
  });

  it("the queued work runs in order, at most 50 steps per tick", async () => {
    expect(STEPS_PER_TICK).toBe(50);
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high");
    const ids = Array.from(
      { length: 120 },
      () => s.deliver({ host: "vpn.example.com" }).id,
    );
    await macrotask();
    expect(s.fake.writes.map((w) => w.id)).toEqual(ids.slice(0, 50));
    await s.clock.advance(0);
    await macrotask();
    expect(s.fake.writes.map((w) => w.id)).toEqual(ids.slice(0, 100));
    await s.clock.advance(0);
    await macrotask();
    expect(s.fake.writes.map((w) => w.id)).toEqual(ids);
  });

  it("a burst past the cap of waiting work skips the rest and says so once", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high");
    for (let i = 0; i < MAX_WAITING_STEPS + 2; i++) {
      s.deliver({ host: "vpn.example.com" });
    }
    expect(messages(s.logs)).toEqual([
      "Hirdman Radar: the traffic work fell behind and skipped some responses",
    ]);
    // Each tick runs STEPS_PER_TICK steps; once they ran there is room again, and a later response is coloured.
    for (let i = 0; i <= MAX_WAITING_STEPS / STEPS_PER_TICK; i++) {
      await macrotask();
      await s.clock.advance(0);
    }
    expect(s.fake.writes).toHaveLength(MAX_WAITING_STEPS);
    const later = s.deliver({ host: "vpn.example.com" });
    await s.drain();
    expect(s.fake.colors.get(later.id)).toBe(HIGHLIGHT_HIGH);
    expect(s.fake.writes).toHaveLength(MAX_WAITING_STEPS + 1);
  });

  it("names found in responses are reported by domain, only while the setting is on", () => {
    const s = setup({ harvest: false });
    s.store().found("example.com", ["www.example.com"]);
    const spec: TrafficSpec = {
      host: "www.example.com",
      contentType: "text/plain",
      body: "see https://api.example.com/ and https://cdn.example.org/",
      // Any header of the response is read, not only the usual host-carrying ones.
      headers: { "X-Upstream": "edge.example.com" },
    };
    s.deliver(spec);
    expect(s.harvests).toEqual([]);
    expect(s.store().host("api.example.com")).toBeUndefined();
    s.state.options = { ...s.state.options, harvest: true };
    s.deliver(spec);
    expect(s.harvests).toEqual([
      { domain: "example.com", hosts: ["edge.example.com", "api.example.com"] },
    ]);
    expect(s.store().host("api.example.com")?.status).toBe("FOUND");
  });

  it("a project change drops the old project's hosts: its batch never reaches the new one", async () => {
    const s = setup({ watchTraffic: true });
    s.deliver({ host: "a.example.com" });
    await s.drain();
    s.fake.switchProject(P2);
    await s.clock.advance(MIN);
    expect(s.queued).toEqual([]);
    s.deliver({ host: "b.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.queued).toEqual([{ hosts: ["b.example.com"], projectId: P2 }]);
    // Without a change event, the next response of the new project resets the watch as well.
    s.deliver({ host: "c.example.com" });
    await s.drain();
    s.fake.current = P1;
    s.deliver({ host: "d.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.queued.slice(1)).toEqual([
      { hosts: ["d.example.com"], projectId: P1 },
    ]);
  });

  it("hosts collected before the user left the project and came back are dropped", async () => {
    const s = setup({ watchTraffic: true });
    s.deliver({ host: "a.example.com" });
    await s.drain();
    s.fake.switchProject(P2);
    s.fake.switchProject(P1);
    await s.clock.advance(MIN);
    expect(s.queued).toEqual([]);
  });

  it("a batch of a project left without any event or response is dropped at its tick", async () => {
    // Two guards meet here: the watch looks at the open project at every tick, and a batch stamped with another
    // project is never queued.
    const s = setup({ watchTraffic: true });
    s.deliver({ host: "a.example.com" });
    await s.drain();
    s.fake.current = P2;
    await s.clock.advance(MIN);
    expect(s.queued).toEqual([]);
  });

  it("ticking Private lets go of the last check, so new hosts are checked once it is unticked", async () => {
    const s = setup({ watchTraffic: true });
    s.deliver({ host: "a.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    // The check of a.example.com waits, which holds later batches back until it ends.
    expect(s.queued).toEqual([{ hosts: ["a.example.com"], projectId: P1 }]);
    s.state.private.add(P1);
    s.deliver({ host: "x.example.com" });
    s.state.private.clear();
    s.deliver({ host: "b.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.queued.slice(1)).toEqual([
      { hosts: ["b.example.com"], projectId: P1 },
    ]);
  });

  it("a colour waiting when highlight is turned off is not written", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high");
    s.deliver({ host: "vpn.example.com" });
    s.state.options = { ...s.state.options, highlight: false };
    await s.drain();
    expect(s.fake.calls).toEqual([]);
  });

  it("a scope answer that comes after a project change is dropped", async () => {
    const s = setup({ watchTraffic: true });
    let answer: (v: boolean) => void = () => undefined;
    s.state.scopeAnswer = () =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
      });
    s.deliver({ host: "a.example.com" });
    await s.drain();
    expect(s.scopeAsked()).toBe(1);
    s.fake.switchProject(P2);
    answer(true);
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.queued).toEqual([]);
  });

  it("a batch that fails reaches the plugin log and the next one still comes", async () => {
    const s = setup({ watchTraffic: true });
    const broken = new Error("queue broke");
    s.state.queue = () => {
      throw broken;
    };
    s.deliver({ host: "a.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.logs).toEqual([
      { message: "Hirdman Radar: traffic check failed", cause: broken },
    ]);
    s.state.queue = (hosts, projectId) => {
      s.queued.push({ hosts: [...hosts], projectId });
      return { state: "WAITING", hosts: [...hosts] };
    };
    s.deliver({ host: "b.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.queued).toEqual([{ hosts: ["b.example.com"], projectId: P1 }]);
  });

  it("every response's host is reported for the Traffic column, whatever the settings", () => {
    const s = setup();
    s.state.private.add(P1);
    s.deliver({ host: "a.example.com" });
    s.deliver({ host: "b.example.com" });
    s.fake.switchProject(undefined);
    s.deliver({ host: "c.example.com" });
    expect(s.hostsSeen).toEqual([`${P1} a.example.com`, `${P1} b.example.com`]);
  });

  it("aFailingListenerNeverStopsARequest", async () => {
    const s = setup({ watchTraffic: true });
    s.state.inScope = () => false;
    s.state.onHost = () => {
      throw new Error("broken");
    };
    expect(() => s.deliver({ host: "a.example.com" })).not.toThrow();
    await s.drain();
    s.deliver({ host: "a.example.com" });
    await s.drain();
    expect(messages(s.logs)).toEqual([
      "Hirdman Radar: traffic check skipped a request",
    ]);
    // The rest of the work still ran: the scope was asked for each response.
    expect(s.scopeAsked()).toBe(2);
  });

  it("does nothing without a current project", async () => {
    const s = setup({ watchTraffic: true, highlight: true, harvest: true });
    s.fake.switchProject(undefined);
    s.deliver({ host: "a.example.com", contentType: "text/html" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.scopeAsked()).toBe(0);
    expect(s.fake.bodyCalls).toBe(0);
    expect(s.hostsSeen).toEqual([]);
    expect(s.hook.stats().responses).toBe(1);
  });
});

describe("HistoryMarks", () => {
  it("trafficFor finds the hosts Caido holds answered requests for", async () => {
    const fake = new FakeTrafficSdk(P1);
    fake.pair({ host: "a.example.com" });
    fake.record("b.example.com");
    const marks = new HistoryMarks(fake.sdk);
    expect(
      await marks.trafficFor([
        "a.example.com",
        "b.example.com",
        "c.example.com",
        "A.example.com",
        'x"y',
      ]),
    ).toEqual(new Set(["a.example.com"]));
    expect(fake.calls).toEqual([
      'query req.host.eq:"a.example.com" and resp.code.gt:0 first 1',
      'query req.host.eq:"b.example.com" and resp.code.gt:0 first 1',
      'query req.host.eq:"c.example.com" and resp.code.gt:0 first 1',
    ]);
  });

  it("color leaves a request of another project, a gone request and a user colour alone", async () => {
    const fake = new FakeTrafficSdk(P1);
    const marks = new HistoryMarks(fake.sdk);
    const a = fake.pair();
    const b = fake.pair({ color: GREEN });
    await marks.color(a.id, HIGHLIGHT_HIGH, P2);
    await marks.color("999", HIGHLIGHT_HIGH, P1);
    await marks.color(b.id, HIGHLIGHT_HIGH, P1);
    expect(fake.writes).toEqual([]);
    await marks.color(a.id, HIGHLIGHT_MEDIUM, P1);
    expect(fake.writes).toEqual([{ id: a.id, color: HIGHLIGHT_MEDIUM }]);
    fake.failGraphql = new Error("down");
    await expect(marks.color(a.id, HIGHLIGHT_HIGH, P1)).rejects.toThrow("down");
  });
});
