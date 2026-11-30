import { describe, expect, it } from "vitest";

import { NewHostBatcher } from "../../src/index";
import { TestClock } from "../fakes/test-clock";

const T0 = Date.parse("2026-11-17T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;

function setup(server = "scan.example.net") {
  const clock = new TestClock(T0);
  const checked = new Map<string, number>();
  const batches: string[][] = [];
  let serverHost = server;
  let reads = 0;
  const b = new NewHostBatcher(clock, (h) => batches.push([...h]), {
    serverHost: () => {
      reads++;
      return serverHost;
    },
  });
  return {
    clock,
    checked,
    batches,
    b,
    setServer: (s: string) => {
      serverHost = s;
    },
    reads: () => reads,
    /** Offers with the check time the test table holds for the host. */
    offer: (h: string) => b.offer(h, checked.get(h)),
  };
}

describe("NewHostBatcher", () => {
  it("drains at most once per minute", async () => {
    const s = setup();
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["a.example.com"]]);
    s.offer("b.example.com");
    await s.clock.advance(30_000);
    expect(s.batches).toHaveLength(1);
    await s.clock.advance(30_000);
    expect(s.batches).toEqual([["a.example.com"], ["b.example.com"]]);
    await s.clock.advance(200_000);
    expect(s.batches).toHaveLength(2);
  });

  it("skips IPs and invalid names", async () => {
    const s = setup();
    s.offer("10.0.0.1");
    s.offer("::1");
    s.offer("[::1]");
    s.offer("_dmarc.example.com");
    s.offer("");
    s.offer("in.example.com");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["in.example.com"]]);
  });

  it("skips internal names", async () => {
    const s = setup();
    for (const h of [
      "srv01.corp.local",
      "jira.internal",
      "nas.home.arpa",
      "pub.example.com",
    ]) {
      s.offer(h);
    }
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["pub.example.com"]]);
  });

  it("skips the radar server", async () => {
    const s = setup("scan.hirdman.pro");
    s.offer("scan.hirdman.pro");
    s.offer("SCAN.hirdman.pro.");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([]);
    s.setServer("radar.local.test");
    s.offer("scan.hirdman.pro");
    s.offer("radar.local.test");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["scan.hirdman.pro"]]);
  });

  it("skips hosts checked within a day", async () => {
    const s = setup();
    s.checked.set("recent.example.com", T0 - 23 * HOUR);
    s.checked.set("old.example.com", T0 - 25 * HOUR);
    s.offer("recent.example.com");
    s.offer("old.example.com");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["old.example.com"]]);
  });

  it("deduplicates", async () => {
    const s = setup();
    for (const h of [
      "a.example.com",
      "A.EXAMPLE.COM",
      "a.example.com.",
      "b.example.com",
    ]) {
      s.offer(h);
    }
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["a.example.com", "b.example.com"]]);
  });

  it("drained hosts wait out the window too", async () => {
    const s = setup();
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    expect(s.batches).toHaveLength(1);
    await s.clock.advance(22 * HOUR);
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    expect(s.batches).toHaveLength(1);
    await s.clock.advance(2 * HOUR);
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["a.example.com"], ["a.example.com"]]);
  });

  it("hosts of a failed check go back to the queue", async () => {
    const s = setup();
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    s.b.retry(s.batches[0] ?? []);
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["a.example.com"], ["a.example.com"]]);
  });

  it("hosts of a cancelled check are taken again when traffic shows them", async () => {
    const s = setup();
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    s.b.forget(s.batches[0] ?? []);
    await s.clock.advance(MIN);
    expect(s.batches).toHaveLength(1);
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([["a.example.com"], ["a.example.com"]]);
  });

  it("hosts given back respect the cap", async () => {
    const s = setup();
    for (let i = 0; i < NewHostBatcher.MAX_PENDING; i++)
      s.offer(`h${i}.example.com`);
    await s.clock.advance(MIN);
    const batch = s.batches[0] ?? [];
    for (let i = 0; i < NewHostBatcher.MAX_PENDING; i++)
      s.offer(`n${i}.example.com`);
    s.b.retry(batch);
    await s.clock.advance(MIN);
    expect(s.batches[1]).toHaveLength(NewHostBatcher.MAX_PENDING);
  });

  it("the server host is compared as a name", async () => {
    const s = setup("SCAN.Hirdman.PRO.");
    s.offer("scan.hirdman.pro");
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([]);
  });

  it("a batch is handed out once", async () => {
    const s = setup();
    s.offer("a.example.com");
    await s.clock.advance(MIN);
    await s.clock.advance(25 * HOUR);
    expect(s.batches).toEqual([["a.example.com"]]);
  });

  it("the server host is read once per drain", async () => {
    const s = setup();
    for (let i = 0; i < 50; i++) s.offer(`h${i}.example.com`);
    expect(s.reads()).toBe(0);
    await s.clock.advance(MIN);
    expect(s.batches[0]).toHaveLength(50);
    expect(s.reads()).toBe(1);
  });

  it("pending is capped", async () => {
    const s = setup();
    for (let i = 0; i < NewHostBatcher.MAX_PENDING + 10; i++)
      s.offer(`h${i}.example.com`);
    await s.clock.advance(MIN);
    expect(s.batches[0]).toHaveLength(NewHostBatcher.MAX_PENDING);
  });

  it("clear drops what is pending", async () => {
    const s = setup();
    s.offer("a.example.com");
    s.b.clear();
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([]);
  });

  it("an offer made while the batch is flushed waits for the next one", async () => {
    // Java: trafficIsNotHeldUpWhileADrainLooksUpHosts; here the flush callback offers and must not lose the host.
    const clock = new TestClock(T0);
    const batches: string[][] = [];
    const b: NewHostBatcher = new NewHostBatcher(clock, (h) => {
      batches.push([...h]);
      if (batches.length === 1) b.offer("late.example.com");
    });
    b.offer("a.example.com");
    await clock.advance(MIN);
    expect(batches).toEqual([["a.example.com"]]);
    await clock.advance(MIN);
    expect(batches).toEqual([["a.example.com"], ["late.example.com"]]);
  });

  it("a flush that throws goes to onError and the next batch still comes", async () => {
    const clock = new TestClock(T0);
    const errors: unknown[] = [];
    const batches: string[][] = [];
    const b = new NewHostBatcher(
      clock,
      (h) => {
        batches.push([...h]);
        if (batches.length === 1) throw new Error("queue broke");
      },
      { onError: (e) => errors.push(e) },
    );
    b.offer("a.example.com");
    await clock.advance(MIN);
    b.offer("b.example.com");
    await clock.advance(MIN);
    expect(errors).toHaveLength(1);
    expect(batches).toEqual([["a.example.com"], ["b.example.com"]]);
  });

  it("onTick is called at every fire, also when no batch leaves", async () => {
    const clock = new TestClock(T0);
    const order: string[] = [];
    const b = new NewHostBatcher(clock, () => order.push("flush"), {
      serverHost: () => "a.example.com",
      onTick: () => order.push("tick"),
    });
    b.offer("a.example.com");
    await clock.advance(MIN);
    expect(order).toEqual(["tick"]);
    b.offer("b.example.com");
    await clock.advance(MIN);
    expect(order).toEqual(["tick", "tick", "flush"]);
  });

  it("close stops the timer", async () => {
    const s = setup();
    s.offer("a.example.com");
    s.b.close();
    await s.clock.advance(MIN);
    expect(s.batches).toEqual([]);
  });
});
