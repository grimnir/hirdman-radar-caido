import { describe, expect, it } from "vitest";

import {
  type JobState,
  NewHostBatcher,
  type TrafficCheck,
  TrafficWatcher,
} from "../../src/index";
import { TestClock } from "../fakes/test-clock";

const T0 = Date.parse("2026-11-17T12:00:00Z");
const MIN = 60_000;

interface FakeCheck extends TrafficCheck {
  state: JobState;
}

function setup() {
  const clock = new TestClock(T0);
  const state: {
    enabled: boolean;
    paused: boolean;
    isPrivate: boolean;
    current: string;
    onQueue?: () => void;
  } = { enabled: true, paused: false, isPrivate: false, current: "A" };
  const stamps: string[] = [];
  const checks: FakeCheck[] = [];
  const waiting: boolean[] = [];
  let scopeAsked = 0;
  let pausedAsked = 0;
  const errors: unknown[] = [];
  const watcher: TrafficWatcher = new TrafficWatcher(
    {
      enabled: () => state.enabled,
      isPrivate: () => state.isPrivate,
      paused: () => {
        pausedAsked++;
        return state.paused;
      },
      queueCheck: (hosts, projectId) => {
        stamps.push(projectId);
        // the adapter drops a batch whose project is no longer the open one
        if (projectId !== state.current) return undefined;
        const c: FakeCheck = { state: "WAITING", hosts: [...hosts] };
        checks.push(c);
        state.onQueue?.();
        return c;
      },
      waiting: (w) => waiting.push(w),
    },
    "A",
    (flush, tick) =>
      new NewHostBatcher(clock, flush, {
        onError: (e) => errors.push(e),
        onTick: tick,
      }),
  );
  return {
    stamps,
    clock,
    state,
    checks,
    waiting,
    errors,
    watcher,
    scopeAsked: () => scopeAsked,
    pausedAsked: () => pausedAsked,
    request: (host: string, inScope: boolean) =>
      watcher.noteRequest(host, () => {
        scopeAsked++;
        return inScope;
      }),
    hostsOf: () => checks.map((c) => c.hosts),
  };
}

describe("TrafficWatcher", () => {
  it("in scope hosts become one host check", async () => {
    const s = setup();
    s.request("a.example.com", true);
    s.request("b.example.com", true);
    s.request("c.example.com", false);
    await s.clock.advance(MIN);
    expect(s.hostsOf()).toEqual([["a.example.com", "b.example.com"]]);
  });

  it("off collects and queues nothing", async () => {
    const s = setup();
    s.state.enabled = false;
    s.request("a.example.com", true);
    s.state.enabled = true;
    await s.clock.advance(MIN);
    expect(s.checks).toEqual([]);
    expect(s.scopeAsked()).toBe(0);
  });

  it("turning off drops what was collected", async () => {
    const s = setup();
    s.request("a.example.com", true);
    s.state.enabled = false;
    await s.clock.advance(MIN);
    s.state.enabled = true;
    await s.clock.advance(MIN);
    expect(s.checks).toEqual([]);
  });

  it("nothing new queues nothing", async () => {
    const s = setup();
    await s.clock.advance(MIN);
    expect(s.checks).toEqual([]);
  });

  it("new hosts wait while the last traffic check is unfinished", async () => {
    const s = setup();
    s.request("a.example.com", true);
    await s.clock.advance(MIN);
    s.request("b.example.com", true);
    await s.clock.advance(MIN);
    // a check waiting for the hourly limit does not pile up others
    expect(s.hostsOf()).toEqual([["a.example.com"]]);
    const first = s.checks[0];
    if (first === undefined) throw new Error("no check");
    first.state = "FAILED";
    await s.clock.advance(MIN);
    // the first check failed, so its host goes out again with the new one
    expect(s.hostsOf()).toEqual([
      ["a.example.com"],
      ["b.example.com", "a.example.com"],
    ]);
  });

  it("a finished check keeps its hosts out for a day", async () => {
    const s = setup();
    s.request("a.example.com", true);
    await s.clock.advance(MIN);
    const first = s.checks[0];
    if (first === undefined) throw new Error("no check");
    first.state = "DONE";
    s.request("a.example.com", true);
    await s.clock.advance(MIN);
    expect(s.hostsOf()).toEqual([["a.example.com"]]);
  });

  it("a cancelled traffic check is not sent again until its hosts show up", async () => {
    const s = setup();
    s.request("a.example.com", true);
    await s.clock.advance(MIN);
    const first = s.checks[0];
    if (first === undefined) throw new Error("no check");
    first.state = "CANCELLED";
    await s.clock.advance(MIN);
    expect(s.checks).toHaveLength(1);
    s.request("a.example.com", true);
    await s.clock.advance(MIN);
    expect(s.hostsOf()).toEqual([["a.example.com"], ["a.example.com"]]);
  });

  it("a host noted once is not asked about scope again until the next drain", async () => {
    const s = setup();
    for (let i = 0; i < 5; i++) s.request("a.example.com", true);
    expect(s.scopeAsked()).toBe(1);
    await s.clock.advance(MIN);
    s.request("a.example.com", true);
    expect(s.scopeAsked()).toBe(2);
  });

  it("out of scope requests are asked each time", async () => {
    // Scope can depend on the path, so a host seen out of scope once may be in scope on its next request.
    const s = setup();
    s.request("a.example.com", false);
    s.request("a.example.com", true);
    expect(s.scopeAsked()).toBe(2);
    await s.clock.advance(MIN);
    expect(s.hostsOf()).toEqual([["a.example.com"]]);
  });

  it("while paused nothing is sent and the hosts stay for the next drain", async () => {
    const s = setup();
    s.request("a.example.com", true);
    s.state.paused = true;
    await s.clock.advance(MIN);
    await s.clock.advance(MIN);
    expect(s.checks).toEqual([]);
    // the page hears of the wait once
    expect(s.waiting).toEqual([true]);
    s.state.paused = false;
    await s.clock.advance(MIN);
    expect(s.hostsOf()).toEqual([["a.example.com"]]);
    expect(s.waiting).toEqual([true, false]);
  });

  it("the wait is not shown while the watch is off and its state is not asked then", async () => {
    const s = setup();
    s.request("a.example.com", true);
    s.state.enabled = false;
    s.state.paused = true;
    await s.clock.advance(MIN);
    expect(s.waiting).toEqual([]);
    expect(s.pausedAsked()).toBe(0);
  });

  it("the noted set starts over past its cap", () => {
    const s = setup();
    for (let i = 0; i <= TrafficWatcher.MAX_NOTED; i++)
      s.request(`h${i}.example.com`, true);
    const before = s.scopeAsked();
    s.request("h0.example.com", true);
    expect(s.scopeAsked()).toBe(before + 1);
  });

  it("a host skipped as checked 23 h ago is offered again after the 24 h mark", async () => {
    const s = setup();
    const checked = T0 - 23 * 3_600_000;
    s.watcher.noteRequest("a.example.com", () => true, checked);
    await s.clock.advance(MIN);
    expect(s.checks).toEqual([]);
    await s.clock.advance(2 * 3_600_000);
    // noted was cleared at the fire, so the next request of the host goes to the batcher again
    s.watcher.noteRequest("a.example.com", () => true, checked);
    await s.clock.advance(MIN);
    expect(s.hostsOf()).toEqual([["a.example.com"]]);
  });

  it("a project switch drops a failed check of the old project", async () => {
    const s = setup();
    s.request("secret.example.com", true);
    await s.clock.advance(MIN);
    const a = s.checks[0];
    if (a === undefined) throw new Error("no check");
    // project A was Private: the runner failed the job without sending anything
    a.state = "FAILED";
    s.state.current = "B";
    s.watcher.reset("B");
    s.request("other.example.org", true);
    await s.clock.advance(2 * MIN);
    expect(s.hostsOf()).toEqual([
      ["secret.example.com"],
      ["other.example.org"],
    ]);
  });

  it("a batch fired after the switch but before reset() is stamped with the old project and dropped", async () => {
    const s = setup();
    s.request("secret.example.com", true);
    // the adapter switched to B, but has not called reset yet
    s.state.current = "B";
    await s.clock.advance(MIN);
    expect(s.stamps).toEqual(["A"]);
    expect(s.checks).toEqual([]);
    s.watcher.reset("B");
    s.request("other.example.org", true);
    await s.clock.advance(MIN);
    expect(s.stamps).toEqual(["A", "B"]);
    expect(s.hostsOf()).toEqual([["other.example.org"]]);
  });

  it("a batch of project A delivered after reset(B) carries A", async () => {
    const s = setup();
    s.request("a.example.com", true);
    // the queue call of A's batch is under way when the project changes inside it
    s.state.onQueue = () => {
      s.state.current = "B";
      s.watcher.reset("B");
    };
    await s.clock.advance(MIN);
    expect(s.stamps).toEqual(["A"]);
    s.state.onQueue = undefined;
    s.request("b.example.com", true);
    await s.clock.advance(MIN);
    expect(s.stamps).toEqual(["A", "B"]);
    expect(s.hostsOf()).toEqual([["a.example.com"], ["b.example.com"]]);
  });

  it("hosts of a batch the adapter dropped are not held out for a day", async () => {
    const s = setup();
    s.request("a.example.com", true);
    s.state.current = "B";
    await s.clock.advance(MIN);
    expect(s.stamps).toEqual(["A"]);
    expect(s.checks).toEqual([]);
    // the same project is open again (no reset in between): the host is taken at its next request
    s.state.current = "A";
    s.request("a.example.com", true);
    await s.clock.advance(MIN);
    expect(s.hostsOf()).toEqual([["a.example.com"]]);
  });

  it("the watcher starts in the project it is given, with no reset", async () => {
    const s = setup();
    s.request("a.example.com", true);
    await s.clock.advance(MIN);
    expect(s.stamps).toEqual(["A"]);
  });

  it("a reset inside queueCheck leaves no check of the old project behind", async () => {
    const s = setup();
    s.request("secret.example.com", true);
    s.state.onQueue = () => {
      s.state.current = "B";
      s.watcher.reset("B");
    };
    await s.clock.advance(MIN);
    s.state.onQueue = undefined;
    const a = s.checks[0];
    if (a === undefined) throw new Error("no check");
    a.state = "FAILED";
    s.request("other.example.org", true);
    await s.clock.advance(2 * MIN);
    // A's failed check must not be re-queued into B
    expect(s.hostsOf()).toEqual([
      ["secret.example.com"],
      ["other.example.org"],
    ]);
  });

  it("reset drops pending hosts, the noted set and the told wait", async () => {
    const s = setup();
    s.request("a.example.com", true);
    s.state.paused = true;
    await s.clock.advance(MIN);
    expect(s.waiting).toEqual([true]);
    s.state.current = "B";
    s.watcher.reset("B");
    s.state.paused = false;
    await s.clock.advance(5 * MIN);
    expect(s.checks).toEqual([]);
    expect(s.waiting).toEqual([true, false]);
    const asked = s.scopeAsked();
    s.request("a.example.com", true);
    expect(s.scopeAsked()).toBe(asked + 1);
  });

  it("nothing is offered while the project is Private", async () => {
    const s = setup();
    s.state.isPrivate = true;
    s.request("a.example.com", true);
    expect(s.scopeAsked()).toBe(0);
    await s.clock.advance(MIN);
    expect(s.checks).toEqual([]);
  });

  it("a batch collected before Private was ticked is dropped", async () => {
    const s = setup();
    s.request("a.example.com", true);
    s.state.isPrivate = true;
    await s.clock.advance(MIN);
    s.state.isPrivate = false;
    await s.clock.advance(MIN);
    expect(s.checks).toEqual([]);
  });

  it("a request without a host is ignored", () => {
    const s = setup();
    s.watcher.noteRequest(undefined, () => true);
    s.watcher.noteRequest("", () => true);
    expect(s.scopeAsked()).toBe(0);
  });

  it("wantsScope says whether noteRequest would ask the scope now", async () => {
    // The Caido adapter asks the scope asynchronously, so it asks first whether the answer is wanted.
    const s = setup();
    expect(s.watcher.wantsScope("a.example.com")).toBe(true);
    expect(s.watcher.wantsScope(undefined)).toBe(false);
    expect(s.watcher.wantsScope("")).toBe(false);
    s.request("a.example.com", true);
    expect(s.watcher.wantsScope("a.example.com")).toBe(false);
    s.request("b.example.com", false);
    expect(s.watcher.wantsScope("b.example.com")).toBe(true);
    await s.clock.advance(MIN);
    expect(s.watcher.wantsScope("a.example.com")).toBe(true);
    s.state.enabled = false;
    expect(s.watcher.wantsScope("c.example.com")).toBe(false);
    s.state.enabled = true;
    s.state.isPrivate = true;
    expect(s.watcher.wantsScope("c.example.com")).toBe(false);
  });

  // not ported: extensionTrafficIsIgnored, intruderScannerAndSequencerRequestsAreNotNoted, intruderAndScannerResponsesAreNotLookedAt,
  // sequencerResponsesAreNotLookedAt, burpAiResponsesAreNotLookedAtButItsHostsAreNoted, everyHostBurpSendsToIsReportedExceptTheExtensions
  // (Burp's ToolType; the Caido adapter decides which requests reach noteRequest and seen)
  // aFailedDrainIsLoggedAndTheWatcherGoesOn and aFailingListenerNeverStopsARequest are ported with the Caido hook, in
  // backend/test/caido/traffic-hook.test.ts, which also says why aDrainThatKeepsFailingIsLoggedOnceThenEveryTenMinutesAndItsEndOnce
  // and aRequestThatCannotBeReadStillPassesAndIsLoggedOnce are not ported.
  // not ported: aRadarCall*, onlyTheRadarsOwnCallsToItsServerAreDropped, theServerUrlOfTheMomentDecides*, anIpv6ServerUrl*,
  // theOwnRequestsThatAreDroppedAreNotReported, theHeadersTheClientSendsNeverMakeItsOwnCallDropped (OwnRequests plumbing of Task 17;
  // its credential rule is classifyAddedHeaders, tested in credential-headers.test.ts)
  // not ported: responsesAreLookedAtExceptTheRadarsOwnAndPassUnchanged, requestsPassUnchanged, startAndCloseRunTheTimer,
  // aWatcherClosedBeforeItStartedNeverStarts (HttpHandler return values and the shared Burp timer; the batcher's own timer is on the Clock)
});
