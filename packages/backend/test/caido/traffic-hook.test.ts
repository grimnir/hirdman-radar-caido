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
import { HISTORY_PAGE, HistoryMarks } from "../../src/caido/history";
import { MAX_WAITING_STEPS, STEPS_PER_TICK } from "../../src/caido/steps";
import {
  ARRIVAL_READ_MS,
  installTrafficHook,
  type ProjectStamp,
} from "../../src/caido/traffic-hook";
import { FakeTrafficSdk, type TrafficSpec } from "../fakes/fake-traffic-sdk";

// Ports the Caido side of Java's TrafficWatcherTest, ProxyHighlightTest, HistoryMarksTest and HostTrafficTest; the
// decisions themselves are core's and are tested in core/test/traffic.
//
// not ported: aRequestThatCannotBeReadStillPassesAndIsLoggedOnce (Burp's HttpRequestToBeSent and its toolSource; a
// response whose reading throws is covered by "odd responses never throw")
// not ported: aDrainThatKeepsFailingIsLoggedOnceThenEveryTenMinutesAndItsEndOnce (Burp's RepeatedFailure; here every
// batch that fails is logged, see aFailedDrainIsLoggedAndTheWatcherGoesOn)
// not ported: everyHostBurpSendsToIsReportedExceptTheExtensions (Burp's ToolType; Caido's hook sees proxied traffic only,
// and every host marks the Traffic column, see "every response's host marks the Traffic column")
// not ported: responsesToTheBrowserPassUnchanged (Montoya's handler return value; Caido's hook cannot change a response)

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

function setup(o: Partial<Options> = {}, start = T0) {
  const clock = new TestClock(start);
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
    trafficChanged: (_projectId: string): void => undefined,
    /** When set, Caido's answer to whether a stamped project is open comes from here instead of the fake's project. */
    isCurrent: undefined as
      ((stamp: ProjectStamp) => Promise<boolean>) | undefined,
    queue: (hosts: readonly string[], projectId: string): TrafficCheck => {
      queued.push({ hosts: [...hosts], projectId });
      return { state: "WAITING", hosts: [...hosts] };
    },
  };
  const queued: { hosts: string[]; projectId: string }[] = [];
  const logs: Logged[] = [];
  const logins: Login[] = [];
  const harvests: { domain: string; hosts: string[] }[] = [];
  const redraws: string[] = [];
  let scopeAsked = 0;
  // The plugin's count of project changes, as it follows the fake's open project.
  let followed = fake.current;
  let generation = 0;
  const projectGeneration = (): number => {
    if (fake.current !== followed) {
      followed = fake.current;
      generation++;
    }
    return generation;
  };
  const hook = installTrafficHook(fake.sdk, {
    storeFor,
    currentProjectId: () => fake.current,
    projectGeneration,
    options: () => state.options,
    isPrivate: (id) => state.private.has(id),
    inScope: (req) => {
      scopeAsked++;
      const host = req.getHost();
      return state.scopeAnswer?.(host) ?? Promise.resolve(state.inScope(host));
    },
    // Caido's answer, as a fresh read gives it.
    isCurrent: (stamp) =>
      state.isCurrent?.(stamp) ??
      Promise.resolve(
        fake.current === stamp.projectId &&
          projectGeneration() === stamp.generation,
      ),
    queue: { checkFromTraffic: (hosts, id) => state.queue(hosts, id) },
    onLogin: (host, page, requestId) => logins.push({ host, page, requestId }),
    onHarvest: (domain, hosts) => harvests.push({ domain, hosts }),
    trafficChanged: (projectId) => {
      redraws.push(projectId);
      state.trafficChanged(projectId);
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
    redraws,
    store: (id = P1) => storeFor(id),
    scopeAsked: () => scopeAsked,
    deliver: (spec: TrafficSpec = {}) => fake.deliver(spec),
    /** The history walks' page queries, by host. */
    walked: () =>
      fake.calls
        .filter((c) => c.endsWith(` first ${String(HISTORY_PAGE)}`))
        .map((c) => /"([^"]*)"/.exec(c)?.[1]),
    /** The Traffic column lookups, by host. */
    lookedUp: () =>
      fake.calls
        .filter((c) => c.endsWith(" first 1"))
        .map((c) => /"([^"]*)"/.exec(c)?.[1]),
    /** Lets the queued work run to its end, tick after tick. */
    drain,
    /** `n` ticks of the history walk's 30 s timer, each walk let run to its end. */
    ticks: async (n = 1) => {
      for (let i = 0; i < n; i++) {
        await clock.advance(30_000);
        await drain();
      }
    },
  };

  async function drain(): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await macrotask();
      await clock.advance(0);
    }
  }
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
    const per = `handler ms per round: ${rounds.map((r) => r.toFixed(1)).join(", ")}`;
    expect(Math.min(...rounds), per).toBeLessThan(50);
    // The cold round pays for the JIT, so it gets a looser bound; it still catches a regression only a cold start shows.
    // This is Node with a JIT: the budget in Caido's QuickJS interpreter is measured live in Task 29.
    expect(rounds[0], per).toBeLessThan(150);
  });

  it("reads the body only for HTML on a known host without a login page", async () => {
    // Harvest is off: it has a body rule of its own (any text type, any host), tested in core.
    const s = setup({ harvest: false });
    const store = s.store();
    store.found("example.com", ["a.example.com", "b.example.com"]);
    store.noteLogin("b.example.com", FORM);
    // The reads come once Caido says the project is still the open one.
    const reads = async (spec: TrafficSpec): Promise<number> => {
      const before = s.fake.bodyCalls + s.fake.rawReads;
      s.deliver(spec);
      await s.drain();
      return s.fake.bodyCalls + s.fake.rawReads - before;
    };
    expect(await reads({ contentType: "text/html", body: "<p>hi</p>" })).toBe(
      2,
    );
    expect(await reads({ contentType: "application/json", body: "{}" })).toBe(
      0,
    );
    expect(await reads({ body: "<p>hi</p>" })).toBe(0);
    expect(
      await reads({
        host: "x.example.org",
        contentType: "text/html",
        body: PASSWORD_PAGE,
      }),
    ).toBe(0);
    expect(
      await reads({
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
    await s.drain();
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
    expect(await reads({ contentType: "text/html", body: PASSWORD_PAGE })).toBe(
      0,
    );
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

  it("a host whose scope test was skipped under a burst is asked again later", async () => {
    const s = setup({ watchTraffic: true, highlight: true });
    checked(s.store(), "vpn.example.com", "high");
    const asked: string[] = [];
    s.state.scopeAnswer = (host) => {
      asked.push(host);
      return Promise.resolve(true);
    };
    // The first response queues a scope test and a colour, every later one a colour: the queue is full.
    for (let i = 0; i < MAX_WAITING_STEPS; i++) {
      s.deliver({ host: "vpn.example.com" });
    }
    s.deliver({ host: "new.example.com" });
    for (let i = 0; i <= MAX_WAITING_STEPS / STEPS_PER_TICK; i++) {
      await macrotask();
      await s.clock.advance(0);
    }
    s.deliver({ host: "new.example.com" });
    await s.drain();
    expect(asked).toEqual(["vpn.example.com", "new.example.com"]);
  });

  it("names found in responses are reported by domain, only while the setting is on", async () => {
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
    await s.drain();
    expect(s.harvests).toEqual([]);
    expect(s.store().host("api.example.com")).toBeUndefined();
    s.state.options = { ...s.state.options, harvest: true };
    s.deliver(spec);
    await s.drain();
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

  it("a response of a project left and opened again before Caido answered asks, notes and colours nothing", async () => {
    const s = setup({ watchTraffic: true, highlight: true, harvest: true });
    checked(s.store(), "vpn.example.com", "high", 12);
    // A clean host is never looked up, so only a response can mark its Traffic column.
    checked(s.store(), "www.example.com", undefined, 0);
    // Caido's answers are held, and then say yes: the hook's own look at the stamp must still drop the work.
    const answers: ((v: boolean) => void)[] = [];
    s.state.isCurrent = () =>
      new Promise<boolean>((resolve) => {
        answers.push(resolve);
      });
    s.deliver({
      host: "vpn.example.com",
      path: "/login",
      contentType: "text/html",
      body: `${PASSWORD_PAGE}<a href="https://new.example.com/">x</a>`,
    });
    s.deliver({ host: "www.example.com" });
    s.deliver({ host: "b1.example.com" });
    s.fake.current = P2;
    s.deliver({ host: "other.example.org" });
    s.fake.current = P1;
    for (const a of answers) a(true);
    await s.drain();
    expect(answers).toHaveLength(4);
    expect(s.scopeAsked()).toBe(0);
    expect(s.logins).toEqual([]);
    expect(s.harvests).toEqual([]);
    expect(s.hook.traffic(P1, "www.example.com")).toBeUndefined();
    // Before the history walk's first 30 s, which colours what P1's own history holds.
    expect(s.fake.writes).toEqual([]);
    await s.clock.advance(MIN);
    await s.drain();
    expect(s.queued).toEqual([]);
  });

  it("a response whose project Caido confirms only after ARRIVAL_READ_MS is left alone", async () => {
    const s = setup({ watchTraffic: true, highlight: true });
    checked(s.store(), "vpn.example.com", "high", 12);
    checked(s.store(), "www.example.com", undefined, 0);
    const answers: ((v: boolean) => void)[] = [];
    s.state.isCurrent = () =>
      new Promise<boolean>((resolve) => {
        answers.push(resolve);
      });
    s.deliver({ host: "vpn.example.com" });
    s.deliver({ host: "www.example.com" });
    s.deliver({ host: "b1.example.com" });
    await s.clock.advance(ARRIVAL_READ_MS + 1);
    for (const a of answers) a(true);
    await s.drain();
    expect(s.scopeAsked()).toBe(0);
    expect(s.hook.traffic(P1, "www.example.com")).toBeUndefined();
    expect(s.fake.writes).toEqual([]);
    // Answered in time, the same responses are noted, asked and coloured.
    answers.length = 0;
    const p = s.deliver({ host: "vpn.example.com" });
    s.deliver({ host: "www.example.com" });
    s.deliver({ host: "b1.example.com" });
    await s.clock.advance(ARRIVAL_READ_MS);
    for (const a of answers) a(true);
    await s.drain();
    expect(s.scopeAsked()).toBe(3);
    expect(s.hook.traffic(P1, "www.example.com")).toBe(true);
    expect(s.fake.writes).toEqual([{ id: p.id, color: HIGHLIGHT_HIGH }]);
  });

  it("aFailedDrainIsLoggedAndTheWatcherGoesOn", async () => {
    const s = setup({ watchTraffic: true });
    const broken = new Error("store broke");
    s.state.queue = () => {
      throw broken;
    };
    s.deliver({ host: "a.example.com" });
    await s.drain();
    await s.clock.advance(MIN);
    await s.drain();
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
    await s.drain();
    expect(s.queued).toEqual([{ hosts: ["b.example.com"], projectId: P1 }]);
  });

  it("every response's host marks the Traffic column, whatever the settings", async () => {
    const s = setup();
    s.store().found("example.com", [
      "a.example.com",
      "b.example.com",
      "c.example.com",
    ]);
    s.state.private.add(P1);
    s.deliver({ host: "a.example.com" });
    s.deliver({ host: "B.example.com" });
    s.deliver({ host: "other.example.org" });
    await s.drain();
    s.fake.switchProject(undefined);
    s.deliver({ host: "c.example.com" });
    await s.drain();
    expect(s.hook.traffic(P1, "a.example.com")).toBe(true);
    expect(s.hook.traffic(P1, "b.example.com")).toBe(true);
    // Only a host with a row is kept, and nothing without an open project.
    expect(s.hook.traffic(P1, "other.example.org")).toBeUndefined();
    expect(s.hook.traffic(P1, "c.example.com")).toBeUndefined();
    expect(s.redraws).toEqual([P1, P1]);
  });

  it("aFailingListenerNeverStopsARequest", async () => {
    const s = setup({ watchTraffic: true });
    s.store().found("example.com", ["a.example.com"]);
    s.state.inScope = () => false;
    s.state.trafficChanged = () => {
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

  it("aResponseThatCannotBeReadPassesAndIsLoggedOnce", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 12);
    const broken: TrafficSpec = { host: "vpn.example.com", idThrows: true };
    expect(() => s.deliver(broken)).not.toThrow();
    expect(() => s.deliver(broken)).not.toThrow();
    await s.drain();
    expect(messages(s.logs)).toEqual([
      "Hirdman Radar: HTTP History highlight skipped a response",
    ]);
    expect((s.logs[0]?.cause as Error).message.startsWith("broken ")).toBe(
      true,
    );
    expect(s.fake.writes).toEqual([]);
  });

  it("a project change that cannot be followed is logged once and never reaches Caido", () => {
    const s = setup({ watchTraffic: true });
    s.state.private.has = () => {
      throw new Error("broken");
    };
    expect(() => {
      s.fake.switchProject(P2);
    }).not.toThrow();
    expect(() => {
      s.fake.switchProject(P1);
    }).not.toThrow();
    expect(s.logs).toEqual([
      {
        message: "Hirdman Radar: traffic check skipped a project change",
        cause: new Error("broken"),
      },
    ]);
  });

  it("does nothing without a current project", async () => {
    const s = setup({ watchTraffic: true, highlight: true, harvest: true });
    s.fake.switchProject(undefined);
    s.deliver({ host: "a.example.com", contentType: "text/html" });
    await s.drain();
    await s.clock.advance(MIN);
    expect(s.scopeAsked()).toBe(0);
    expect(s.fake.bodyCalls).toBe(0);
    expect(s.redraws).toEqual([]);
    expect(s.hook.stats().responses).toBe(1);
  });
});

describe("the Traffic column", () => {
  it("hosts with leaks are looked up one per step with a pause between, and traffic that passes marks a host once Caido says its project is open", async () => {
    const s = setup();
    s.fake.pair({ host: "b.example.com" });
    for (const host of ["a.example.com", "b.example.com", "c.example.com"]) {
      checked(s.store(), host, "low", 1);
    }
    checked(s.store(), "clean.example.com", undefined, 0);
    await s.drain();
    expect(s.lookedUp()).toEqual([]);
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual(["a.example.com"]);
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual(["a.example.com", "b.example.com"]);
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual([
      "a.example.com",
      "b.example.com",
      "c.example.com",
    ]);
    expect(s.hook.traffic(P1, "a.example.com")).toBe(false);
    expect(s.hook.traffic(P1, "b.example.com")).toBe(true);
    expect(s.hook.traffic(P1, "clean.example.com")).toBeUndefined();
    expect(s.redraws).toEqual([P1, P1, P1]);
    s.deliver({ host: "a.example.com" });
    await s.drain();
    expect(s.hook.traffic(P1, "a.example.com")).toBe(true);
    await s.clock.advance(MIN);
    expect(s.lookedUp()).toHaveLength(3);
  });

  it("the rows already in the table are looked up once the saved results are in", async () => {
    const s = setup();
    s.fake.pair({ host: "a.example.com" });
    const store = s.store(P2);
    checked(store, "a.example.com", "low", 1);
    checked(store, "b.example.com", undefined, 0);
    s.fake.current = P2;
    s.hook.loaded(P2);
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual(["a.example.com"]);
    expect(s.hook.traffic(P2, "a.example.com")).toBe(true);
  });

  it("a lookup is made only in its project's Caido and never while it is Private, and is made once it is open again", async () => {
    const s = setup();
    s.fake.pair({ host: "a.example.com" });
    s.state.private.add(P1);
    s.deliver({ host: "x.example.org" });
    checked(s.store(), "a.example.com", "low", 1);
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual([]);
    expect(s.hook.traffic(P1, "a.example.com")).toBeUndefined();
    // Unticked: the next response sees it, and the host is looked up.
    s.state.private.clear();
    s.deliver({ host: "x.example.org" });
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual(["a.example.com"]);
    // A host checked while another project is open waits for its own project.
    s.fake.switchProject(P2);
    checked(s.store(), "b.example.com", "low", 1);
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual(["a.example.com"]);
    s.fake.switchProject(P1);
    await s.clock.advance(1000);
    expect(s.lookedUp()).toEqual(["a.example.com", "b.example.com"]);
    expect(s.hook.traffic(P1, "b.example.com")).toBe(false);
  });

  it("a lookup that fails is logged once and the next hosts are still looked up", async () => {
    const s = setup();
    s.fake.pair({ host: "b.example.com" });
    let fail = true;
    s.fake.duringQuery = () => {
      if (fail) {
        fail = false;
        throw new Error("down");
      }
    };
    checked(s.store(), "a.example.com", "low", 1);
    checked(s.store(), "b.example.com", "low", 1);
    await s.clock.advance(2000);
    expect(s.lookedUp()).toEqual(["a.example.com", "b.example.com"]);
    expect(s.hook.traffic(P1, "a.example.com")).toBeUndefined();
    expect(s.hook.traffic(P1, "b.example.com")).toBe(true);
    expect(s.logs).toEqual([
      {
        message: "Hirdman Radar: the Traffic column lookup failed",
        cause: new Error("down"),
      },
    ]);
  });

  it("aRedrawThatThrowsIsLoggedOnceNotOnEveryLookup", async () => {
    const s = setup();
    s.state.trafficChanged = () => {
      throw new Error("redraw");
    };
    for (const host of ["a.example.com", "b.example.com", "c.example.com"]) {
      checked(s.store(), host, "low", 1);
    }
    await s.clock.advance(3000);
    expect(s.lookedUp()).toHaveLength(3);
    expect(s.redraws).toHaveLength(3);
    expect(s.logs).toEqual([
      {
        message: "Hirdman Radar: the Traffic column could not be redrawn",
        cause: new Error("redraw"),
      },
    ]);
  });

  it("a closed hook looks up and marks nothing", async () => {
    const s = setup();
    s.hook.close();
    checked(s.store(), "a.example.com", "low", 1);
    s.deliver({ host: "a.example.com" });
    await s.clock.advance(MIN);
    expect(s.lookedUp()).toEqual([]);
    expect(s.hook.traffic(P1, "a.example.com")).toBeUndefined();
    expect(s.hook.stats().responses).toBe(1);
  });
});

// not ported: theTimerTicksEvery30SecondsUntilClosed (Burp's start() and running() on its shared timer; here the timer
// starts with the hook, see "the history walk runs every 30 s until the hook is closed")
// not ported: theUsersColourStaysAndANoteIsAddedOnce (Burp's notes; the plugin writes no notes in Caido, and the user's
// colour is kept, see "the walk leaves a colour the user set")
describe("the history walk", () => {
  it("oneWalkMarksTheQueuedHostsAndKeepsNothing", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    checked(s.store(), "mail.example.com", "medium", 0);
    const vpn = s.fake.pair({ host: "VPN.example.com" });
    const mail = s.fake.pair({ host: "mail.example.com" });
    const other = s.fake.pair({ host: "www.example.org" });
    await s.ticks();
    expect(s.walked()).toEqual(["vpn.example.com", "mail.example.com"]);
    expect(s.fake.colors.get(vpn.id)).toBe(HIGHLIGHT_HIGH);
    expect(s.fake.colors.get(mail.id)).toBe(HIGHLIGHT_MEDIUM);
    expect(s.fake.colors.get(other.id)).toBe("");
  });

  it("the walk leaves a colour the user set", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    const had = s.fake.pair({ host: "vpn.example.com" });
    const green = s.fake.pair({ host: "vpn.example.com", color: GREEN });
    await s.ticks();
    expect(s.fake.writes).toEqual([{ id: had.id, color: HIGHLIGHT_HIGH }]);
    expect(s.fake.colors.get(green.id)).toBe(GREEN);
  });

  it("a walk reads a large history page by page", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    const ids = Array.from(
      { length: HISTORY_PAGE + 1 },
      () => s.fake.pair({ host: "vpn.example.com" }).id,
    );
    await s.ticks();
    expect(s.walked()).toEqual(["vpn.example.com", "vpn.example.com"]);
    expect(s.fake.writes.map((w) => w.id)).toEqual(ids);
  });

  it("turned off during a walk, the rest of the history is left alone", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    const ids = Array.from(
      { length: HISTORY_PAGE + 1 },
      () => s.fake.pair({ host: "vpn.example.com" }).id,
    );
    s.fake.duringRead = (id) => {
      if (id === ids[HISTORY_PAGE - 1]) {
        s.state.options = { ...s.state.options, highlight: false };
      }
    };
    await s.ticks();
    // The request being coloured when the setting went off is finished; no later page is read.
    expect(s.walked()).toEqual(["vpn.example.com"]);
    expect(s.fake.writes).toHaveLength(HISTORY_PAGE);
  });

  it("nothingQueuedMeansNoWalk", async () => {
    const s = setup({ highlight: true });
    await s.ticks();
    checked(s.store(), "low.example.com", "low", 0);
    checked(s.store(), "clean.example.com", undefined, 0);
    await s.ticks();
    expect(s.walked()).toEqual([]);
  });

  it("aBatchIsWalkedOnceAndNotAgain", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    await s.ticks(2);
    expect(s.walked()).toEqual(["vpn.example.com"]);
  });

  it("hostsCheckedWhileTheSettingIsOffAreNotCollected", async () => {
    const s = setup({ highlight: false });
    checked(s.store(), "vpn.example.com", "high", 2);
    s.state.options = { ...s.state.options, highlight: true };
    await s.ticks();
    expect(s.walked()).toEqual([]);
  });

  it("turnedOffBeforeTheWalkDropsTheBatch", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    s.state.options = { ...s.state.options, highlight: false };
    await s.ticks();
    s.state.options = { ...s.state.options, highlight: true };
    await s.ticks();
    expect(s.walked()).toEqual([]);
  });

  it("aHostWhoseRiskFellIsLeftAlone", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    checked(s.store(), "vpn.example.com", undefined, 0);
    const m = s.fake.pair({ host: "vpn.example.com" });
    await s.ticks();
    expect(s.fake.colors.get(m.id)).toBe("");
    expect(s.fake.writes).toEqual([]);
  });

  it("anItemThatCannotBeReadIsSkippedAndLoggedOnce", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    checked(s.store(), "mail.example.com", "high", 2);
    const broken = [
      s.fake.pair({ host: "mail.example.com" }),
      s.fake.pair({ host: "mail.example.com" }),
    ];
    for (const b of broken) s.fake.unreadable.add(b.id);
    const ok = s.fake.pair({ host: "vpn.example.com" });
    await s.ticks();
    expect(messages(s.logs)).toEqual([
      "Hirdman Radar: HTTP History marks skipped an item",
    ]);
    expect(s.fake.colors.get(ok.id)).toBe(HIGHLIGHT_HIGH);
  });

  it("the history walk runs every 30 s until the hook is closed", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    await s.clock.advance(29_000);
    await s.drain();
    expect(s.walked()).toEqual([]);
    await s.clock.advance(1000);
    await s.drain();
    expect(s.walked()).toEqual(["vpn.example.com"]);
    s.hook.close();
    checked(s.store(), "mail.example.com", "high", 2);
    await s.ticks(2);
    expect(s.walked()).toEqual(["vpn.example.com"]);
  });

  it("aClosedCopyCollectsNothing", async () => {
    const s = setup({ highlight: true });
    s.hook.close();
    checked(s.store(), "vpn.example.com", "high", 2);
    await s.ticks();
    expect(s.walked()).toEqual([]);
  });

  it("aSlowWalkMakesTheNextOneWaitFiveMinutes", async () => {
    const s = setup({ highlight: true });
    s.fake.duringQuery = (first) => {
      if (first === HISTORY_PAGE) s.clock.jump(301);
    };
    checked(s.store(), "vpn.example.com", "high", 2);
    await s.ticks();
    checked(s.store(), "mail.example.com", "high", 2);
    await s.ticks();
    expect(s.walked(), "30 s is too soon after a slow walk").toEqual([
      "vpn.example.com",
    ]);
    await s.ticks(9);
    expect(s.walked()).toEqual(["vpn.example.com", "mail.example.com"]);
  });

  it("aFastWalkIsFollowedAfter30Seconds", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    await s.ticks();
    checked(s.store(), "mail.example.com", "high", 2);
    await s.clock.advance(29_000);
    await s.drain();
    expect(s.walked()).toEqual(["vpn.example.com"]);
    await s.clock.advance(2000);
    await s.drain();
    expect(s.walked()).toEqual(["vpn.example.com", "mail.example.com"]);
  });

  it("aClosedMarkerStopsAWalkInProgress", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    const first = s.fake.pair({ host: "vpn.example.com" });
    const later = s.fake.pair({ host: "vpn.example.com" });
    // The unload comes while the walk goes through the requests.
    s.fake.duringRead = (id) => {
      if (id === first.id) s.hook.close();
    };
    await s.ticks();
    expect(s.walked()).toEqual(["vpn.example.com"]);
    expect(s.fake.colors.get(later.id), "requests after the unload").toBe("");
  });

  it("aNegativeClockDoesNotBlockTheFirstWalk", async () => {
    const s = setup({ highlight: true }, -5_000_000_000_000);
    checked(s.store(), "vpn.example.com", "high", 2);
    await s.ticks();
    expect(s.walked()).toEqual(["vpn.example.com"]);
  });

  it("aFastWalkRepeatsOnTheNextTick", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    await s.ticks();
    checked(s.store(), "mail.example.com", "high", 2);
    await s.ticks();
    expect(s.walked(), "every 30 s, not every 60 s").toEqual([
      "vpn.example.com",
      "mail.example.com",
    ]);
  });

  it("the walk colours only in the project its host was checked in", async () => {
    const s = setup({ highlight: true });
    checked(s.store(), "vpn.example.com", "high", 2);
    const item = s.fake.pair({ host: "vpn.example.com" });
    // Another project is open at the tick: its own batch is empty, and this one waits.
    s.fake.current = P2;
    await s.ticks();
    expect(s.walked()).toEqual([]);
    s.fake.current = P1;
    // The project changes while the page is read: nothing of it is coloured.
    s.fake.duringQuery = (first) => {
      if (first === HISTORY_PAGE) s.fake.current = P2;
    };
    await s.ticks();
    expect(s.walked()).toEqual(["vpn.example.com"]);
    expect(s.fake.calls.filter((c) => c.startsWith("read"))).toEqual([]);
    expect(s.fake.colors.get(item.id)).toBe("");
  });
});

describe("HistoryMarks", () => {
  it("theSiteMapLookupAsksOnlyForTheHostAndLoadsItemsOfIt", async () => {
    const fake = new FakeTrafficSdk(P1);
    // Java's site map URLs, as Caido keeps them: by host and path, with or without a response.
    fake.pair({ host: "other.example.com", path: "/" });
    fake.record("a.example.com", "/");
    fake.record("a.example.com", "/x");
    fake.pair({ host: "a.example.com", path: "/login" });
    fake.pair({ host: "aa.example.com", path: "/" });
    fake.pair({ host: "a.example.com", path: "/b" });
    const marks = new HistoryMarks(fake.sdk);
    expect(await marks.hasTraffic("a.example.com", P1)).toBe(true);
    // The plugin's own entry has no response, and the next items have none either; Caido filters them out on its
    // side, where Burp loaded them on the way, so only the item with a response is loaded and the host is settled.
    expect(fake.calls).toEqual([
      'query req.host.eq:"a.example.com" and resp.code.gt:0 first 1',
    ]);
    expect(fake.loaded).toEqual(["a.example.com /login"]);
    expect(
      await new HistoryMarks(new FakeTrafficSdk(P1).sdk).hasTraffic(
        "a.example.com",
        P1,
      ),
    ).toBe(false);
  });

  it("hasTraffic asks nothing for another project or an odd name, and drops an answer the switch overtook", async () => {
    const fake = new FakeTrafficSdk(P1);
    fake.pair({ host: "a.example.com" });
    const marks = new HistoryMarks(fake.sdk);
    expect(await marks.hasTraffic("a.example.com", P2)).toBeUndefined();
    expect(await marks.hasTraffic("A.example.com", P1)).toBe(false);
    expect(await marks.hasTraffic('x"y', P1)).toBe(false);
    expect(fake.calls).toEqual([]);
    fake.duringQuery = () => {
      fake.current = P2;
    };
    expect(await marks.hasTraffic("a.example.com", P1)).toBeUndefined();
  });

  it("requestsOf pages through a host's answered requests in its own project", async () => {
    const fake = new FakeTrafficSdk(P1);
    const ids = Array.from(
      { length: HISTORY_PAGE + 1 },
      () => fake.pair({ host: "a.example.com" }).id,
    );
    fake.pair({ host: "b.example.com" });
    fake.record("a.example.com");
    const marks = new HistoryMarks(fake.sdk);
    const first = await marks.requestsOf("a.example.com", P1, undefined);
    expect(first?.ids).toEqual(ids.slice(0, HISTORY_PAGE));
    expect(first?.next).toBeDefined();
    const second = await marks.requestsOf("a.example.com", P1, first?.next);
    expect(second).toEqual({ ids: ids.slice(HISTORY_PAGE), next: undefined });
    expect(fake.calls).toEqual([
      `query req.host.eq:"a.example.com" and resp.code.gt:0 first ${String(HISTORY_PAGE)}`,
      `query req.host.eq:"a.example.com" and resp.code.gt:0 first ${String(HISTORY_PAGE)}`,
    ]);
    expect(
      await marks.requestsOf("a.example.com", P2, undefined),
    ).toBeUndefined();
    expect(await marks.requestsOf('x"y', P1, undefined)).toEqual({
      ids: [],
      next: undefined,
    });
    expect(fake.calls).toHaveLength(2);
    // A switch while the page is read: the page is another project's.
    fake.duringQuery = () => {
      fake.current = P2;
    };
    expect(
      await marks.requestsOf("a.example.com", P1, undefined),
    ).toBeUndefined();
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
