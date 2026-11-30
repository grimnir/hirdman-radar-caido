import { describe, expect, it } from "vitest";

import { HostTraffic } from "../../src/index";

function setup(
  rows: readonly string[] = ["a.example.com", "b.example.com", "c.example.com"],
) {
  const hasRow = new Set(rows);
  const asked: string[] = [];
  const inSiteMap = new Set<string>();
  const failing = new Set<string>();
  let changes = 0;
  let walkMs = 0;
  let now = 0;
  const traffic = new HostTraffic(
    (h) => hasRow.has(h),
    () => {
      changes++;
    },
  );
  const ask = (host: string): boolean => {
    asked.push(host);
    if (failing.has(host)) throw new Error(`broken ${host}`);
    now += walkMs;
    return inSiteMap.has(host);
  };
  return {
    traffic,
    asked,
    inSiteMap,
    failing,
    ask,
    clock: () => now,
    changes: () => changes,
    walk: (ms: number) => {
      walkMs = ms;
    },
    step: () => traffic.step(ask, () => now).delayMs,
    outcome: () => traffic.step(ask, () => now),
  };
}

describe("HostTraffic", () => {
  it("unknown until looked up", () => {
    expect(setup().traffic.traffic("a.example.com")).toBeUndefined();
  });

  it("one host per step with a pause between", () => {
    const s = setup();
    s.inSiteMap.add("b.example.com");
    expect(
      s.traffic.lookUp(["a.example.com", "b.example.com", "c.example.com"]),
    ).toBe(true);
    expect(s.step()).toBe(HostTraffic.PAUSE_MS);
    expect(s.asked).toEqual(["a.example.com"]);
    expect(s.step()).toBe(HostTraffic.PAUSE_MS);
    expect(s.step()).toBeUndefined();
    expect(s.asked).toEqual([
      "a.example.com",
      "b.example.com",
      "c.example.com",
    ]);
    expect(s.traffic.traffic("a.example.com")).toBe(false);
    expect(s.traffic.traffic("b.example.com")).toBe(true);
    expect(s.traffic.traffic("c.example.com")).toBe(false);
    expect(s.changes()).toBe(3);
  });

  it("a slow walk lengthens the pause", () => {
    const s = setup();
    s.walk(301);
    s.traffic.lookUp(["a.example.com", "b.example.com", "c.example.com"]);
    expect(s.step()).toBe(HostTraffic.SLOW_PAUSE_MS);
    s.walk(300);
    expect(s.step()).toBe(HostTraffic.PAUSE_MS);
  });

  it("a host is looked up once", () => {
    const s = setup();
    expect(s.traffic.lookUp(["a.example.com", "a.example.com"])).toBe(true);
    expect(s.traffic.lookUp(["a.example.com"])).toBe(false);
    while (s.step() !== undefined) {
      // run to the end
    }
    expect(s.traffic.lookUp(["a.example.com"])).toBe(false);
    expect(s.asked).toEqual(["a.example.com"]);
  });

  it("traffic that arrives marks the host at once", () => {
    const s = setup();
    s.traffic.lookUp(["a.example.com"]);
    s.step();
    expect(s.traffic.traffic("a.example.com")).toBe(false);
    const before = s.changes();
    s.traffic.seen("a.example.com");
    expect(s.traffic.traffic("a.example.com")).toBe(true);
    expect(s.changes()).toBe(before + 1);
    s.traffic.seen("a.example.com");
    expect(s.changes()).toBe(before + 1);
  });

  it("traffic of a host without a row is not kept", () => {
    const s = setup();
    s.traffic.seen("other.example.net");
    expect(s.traffic.traffic("other.example.net")).toBeUndefined();
    expect(s.changes()).toBe(0);
  });

  it("traffic before the lookup saves the lookup", () => {
    const s = setup();
    s.traffic.seen("a.example.com");
    expect(s.traffic.lookUp(["a.example.com"])).toBe(false);
    expect(s.step()).toBeUndefined();
    expect(s.asked).toEqual([]);
    expect(s.traffic.traffic("a.example.com")).toBe(true);
  });

  it("host names are matched in lower case", () => {
    const s = setup();
    s.traffic.seen("A.Example.com");
    expect(s.traffic.traffic("a.example.com")).toBe(true);
    expect(s.traffic.traffic("A.EXAMPLE.COM")).toBe(true);
  });

  it("after close nothing is asked or kept", () => {
    const s = setup(["a.example.com", "b.example.com", "c.example.com"]);
    s.traffic.lookUp(["a.example.com", "b.example.com"]);
    s.traffic.close();
    expect(s.step()).toBeUndefined();
    s.traffic.seen("c.example.com");
    expect(s.traffic.lookUp(["c.example.com"])).toBe(false);
    expect(s.step()).toBeUndefined();
    expect(s.asked).toEqual([]);
    expect(s.traffic.traffic("c.example.com")).toBeUndefined();
  });

  it("a lookup that throws leaves the next hosts to be looked up", () => {
    const s = setup();
    s.failing.add("a.example.com");
    s.traffic.lookUp(["a.example.com", "b.example.com"]);
    const first = s.outcome();
    expect(first.errors).toHaveLength(1);
    expect(first.delayMs).toBe(HostTraffic.PAUSE_MS);
    expect(s.traffic.traffic("a.example.com")).toBeUndefined();
    expect(s.changes()).toBe(0);
    expect(s.step()).toBeUndefined();
    expect(s.asked).toEqual(["a.example.com", "b.example.com"]);
    expect(s.traffic.traffic("b.example.com")).toBe(false);
    // the failed host stays unknown and can be asked for again later
    expect(s.traffic.lookUp(["a.example.com"])).toBe(true);
  });

  it("a redraw that throws neither hides the lookup nor stops the next hosts", () => {
    const traffic = new HostTraffic(
      () => true,
      () => {
        throw new Error("redraw");
      },
    );
    traffic.lookUp(["a.example.com", "b.example.com"]);
    const first = traffic.step(
      () => true,
      () => 0,
    );
    expect(first.errors).toHaveLength(1);
    expect(first.delayMs).toBe(HostTraffic.PAUSE_MS);
    expect(traffic.traffic("a.example.com")).toBe(true);
    expect(
      traffic.step(
        () => false,
        () => 0,
      ).errors,
    ).toHaveLength(1);
    expect(traffic.traffic("b.example.com")).toBe(false);
  });

  it("an asynchronous lookup takes its host with next and answers with record", () => {
    const s = setup();
    expect(
      s.traffic.lookUp(["a.example.com", "b.example.com", "c.example.com"]),
    ).toBe(true);
    const a = s.traffic.next();
    expect(a).toBe("a.example.com");
    // Traffic that comes while the lookup is out wins over its answer, and the queue is not scheduled twice.
    s.traffic.seen("a.example.com");
    expect(s.traffic.lookUp(["a.example.com"])).toBe(false);
    expect(s.traffic.record("a.example.com", false, 5)).toEqual({
      delayMs: HostTraffic.PAUSE_MS,
      errors: [],
    });
    expect(s.traffic.traffic("a.example.com")).toBe(true);
    // A lookup that failed, or was not made, leaves its host unknown and the pause as it was.
    expect(s.traffic.next()).toBe("b.example.com");
    expect(s.traffic.record("b.example.com", undefined, 999).delayMs).toBe(
      HostTraffic.PAUSE_MS,
    );
    expect(s.traffic.traffic("b.example.com")).toBeUndefined();
    expect(s.traffic.next()).toBe("c.example.com");
    expect(s.traffic.record("c.example.com", false, 301)).toEqual({
      delayMs: undefined,
      errors: [],
    });
    expect(s.traffic.traffic("c.example.com")).toBe(false);
    expect(s.traffic.next()).toBeUndefined();
    // Nothing is on its way, so the next host gets a step of its own.
    expect(s.traffic.lookUp(["b.example.com"])).toBe(true);
    expect(s.traffic.next()).toBe("b.example.com");
    expect(s.traffic.record("b.example.com", true, 0).delayMs).toBeUndefined();
    // The traffic, then each answer: a redraw per answer, as in step.
    expect(s.changes()).toBe(4);
  });

  // not ported: anItemThatCannotBeReadDoesNotEndTheWalkAndAClosedWatcherStopsIt (Burp's SiteMap node filter; Caido filters
  // by host on its side and hands back one answered item, see theSiteMapLookupAsksOnlyForTheHostAndLoadsItemsOfIt in
  // backend/test/caido/traffic-hook.test.ts, which also ports aRedrawThatThrowsIsLoggedOnceNotOnEveryLookup)
});
