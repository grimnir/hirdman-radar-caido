import { hostResult } from "core";
import type { RowDto, RowsDelta } from "shared";
import { describe, expect, it } from "vitest";

import { TestClock } from "../../../core/test/fakes/test-clock";
import { ROWS_EVERY_MS, RowsEmitter } from "../../src/services/emitter";

// Replaces Burp's UpdateCoalescer: bursts of row changes become one radar:rows event per ROWS_EVERY_MS, which carries
// the rows as they are when it is sent and the hosts that are gone.

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

function row(host: string): RowDto {
  return {
    result: hostResult({ host, domain: "example.com", status: "FOUND" }),
    marks: {},
  };
}

function setup(): {
  clock: TestClock;
  sent: RowsDelta[];
  rows: Map<string, RowDto>;
  logs: string[];
  emitter: RowsEmitter;
} {
  const clock = new TestClock(0);
  const sent: RowsDelta[] = [];
  const rows = new Map<string, RowDto>();
  const logs: string[] = [];
  const emitter = new RowsEmitter({
    send: (delta) => sent.push(delta),
    row: (projectId, host) => rows.get(`${projectId} ${host}`),
    clock,
    log: (message) => logs.push(message),
  });
  return { clock, sent, rows, logs, emitter };
}

describe("rows emitter", () => {
  it("emitter coalesces 200 row changes into one event", async () => {
    const s = setup();
    for (let i = 0; i < 200; i++) {
      const host = `h${i}.example.com`;
      s.rows.set(`${P1} ${host}`, row(host));
      s.emitter.changed(P1, [host]);
    }
    s.emitter.changed(P1, ["gone.example.com"]);
    await s.clock.advance(ROWS_EVERY_MS - 1);
    expect(s.sent).toEqual([]);
    await s.clock.advance(1);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]?.projectId).toBe(P1);
    expect(s.sent[0]?.rows.map((r) => r.result.host)).toEqual(
      Array.from({ length: 200 }, (_, i) => `h${i}.example.com`),
    );
    expect(s.sent[0]?.removed).toEqual(["gone.example.com"]);
    await s.clock.advance(ROWS_EVERY_MS * 4);
    expect(s.sent, "nothing changed since").toHaveLength(1);
    s.emitter.changed(P1, ["h1.example.com"]);
    await s.clock.advance(ROWS_EVERY_MS);
    expect(s.sent).toHaveLength(2);
    expect(s.sent[1]?.rows.map((r) => r.result.host)).toEqual([
      "h1.example.com",
    ]);
    expect(ROWS_EVERY_MS).toBe(250);
  });

  it("an event carries the row as it is when sent, once per host", async () => {
    const s = setup();
    s.rows.set(`${P1} a.example.com`, row("a.example.com"));
    s.emitter.changed(P1, ["a.example.com", "a.example.com"]);
    const later: RowDto = {
      result: hostResult({
        host: "a.example.com",
        domain: "example.com",
        status: "CHECKED",
      }),
      marks: { traffic: true },
    };
    s.rows.set(`${P1} a.example.com`, later);
    s.emitter.changed(P1, ["a.example.com"]);
    await s.clock.advance(ROWS_EVERY_MS);
    expect(s.sent).toEqual([{ projectId: P1, rows: [later], removed: [] }]);
  });

  it("each project gets its own event", async () => {
    const s = setup();
    s.rows.set(`${P2} b.example.com`, row("b.example.com"));
    s.emitter.changed(P1, ["a.example.com"]);
    s.emitter.changed(P2, ["b.example.com"]);
    await s.clock.advance(ROWS_EVERY_MS);
    expect(s.sent).toEqual([
      { projectId: P1, rows: [], removed: ["a.example.com"] },
      { projectId: P2, rows: [row("b.example.com")], removed: [] },
    ]);
  });

  it("a failed send is logged and later changes still go out", async () => {
    const s = setup();
    let fail = true;
    const sent: RowsDelta[] = [];
    const emitter = new RowsEmitter({
      send: (delta) => {
        if (fail) throw new Error("no frontend");
        sent.push(delta);
      },
      row: () => undefined,
      clock: s.clock,
      log: (message) => s.logs.push(message),
    });
    emitter.changed(P1, ["a.example.com"]);
    emitter.changed(P2, ["b.example.com"]);
    await s.clock.advance(ROWS_EVERY_MS);
    expect(s.logs).toEqual([
      "Hirdman Radar: the results page could not be updated",
      "Hirdman Radar: the results page could not be updated",
    ]);
    fail = false;
    emitter.changed(P1, ["c.example.com"]);
    await s.clock.advance(ROWS_EVERY_MS);
    expect(sent).toEqual([
      { projectId: P1, rows: [], removed: ["c.example.com"] },
    ]);
  });
});
