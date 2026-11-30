/* eslint-disable compat/compat -- tests run in Node */
import { type HostResult, ResultStore, triage } from "core";
import { describe, expect, it } from "vitest";

import type { Repo } from "../../src/storage/repo";
import {
  RETRY_MS,
  SAVE_DELAY_MS,
  SaveScheduler,
} from "../../src/storage/save-scheduler";

import {
  apply,
  P1,
  P2,
  plainCheck,
  reopen,
  type Setup,
  setup,
} from "./samples";

// Ports the save timing of Java ProjectStoreTest. Burp wrote changed domains every 30 s, at once when a job finished
// (saveNow) and at unload, and held domains back while a job ran because each save rewrote a whole domain into the
// project file. Here a save upserts only the changed rows, so there is no job throttle: changes are written at most
// once a second per project, and flush (a finished job, a project switch) writes at once.

interface Call {
  readonly projectId: string;
  readonly hosts: string[];
  readonly removed: string[];
}

/** Records every saveRows; `gate`, when set, holds the call back until it resolves. */
function spy(repo: Repo): {
  calls: Call[];
  gate: { wait?: Promise<void> | undefined };
} {
  const calls: Call[] = [];
  const gate: { wait?: Promise<void> | undefined } = {};
  const real = repo.saveRows.bind(repo);
  repo.saveRows = async (projectId, rows, removed, epoch) => {
    calls.push({
      projectId,
      hosts: rows.map((r) => r.host),
      removed: [...removed],
    });
    const wait = gate.wait;
    if (wait !== undefined) await wait;
    return real(projectId, rows, removed, epoch);
  };
  return { calls, gate };
}

/** Lets every promise that can settle settle. */
function idle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function rows(n: number, domain = "example.com"): HostResult[] {
  const s = new ResultStore();
  return Array.from({ length: n }, (_, i) =>
    apply(s, domain, plainCheck(`h${i}.${domain}`)),
  );
}

async function savedHosts(s: Setup, projectId: string): Promise<string[]> {
  return (await reopen(s).loadProject(projectId)).store
    .all()
    .map((r) => r.host);
}

describe("save scheduler", () => {
  it("SaveScheduler writes once per second and flush writes at once", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a, b, c, d, e] = rows(5);
    saves.rowsChanged(P1, [a!], []);
    saves.rowsChanged(P1, [b!], []);
    await s.clock.advance(999);
    await idle();
    expect(calls).toEqual([]);
    await s.clock.advance(1);
    await idle();
    expect(calls).toEqual([
      { projectId: P1, hosts: [a!.host, b!.host], removed: [] },
    ]);

    saves.rowsChanged(P1, [c!], []);
    await s.clock.advance(500);
    saves.rowsChanged(P1, [d!], []);
    await s.clock.advance(499);
    await idle();
    expect(calls, "changes keep coming: still one write a second").toHaveLength(
      1,
    );
    await s.clock.advance(1);
    await idle();
    expect(calls[1]).toEqual({
      projectId: P1,
      hosts: [c!.host, d!.host],
      removed: [],
    });

    saves.rowsChanged(P1, [e!], []);
    await saves.flush();
    expect(calls, "flush does not wait for the timer").toHaveLength(3);
    expect(calls[2]!.hosts).toEqual([e!.host]);
    await s.clock.advance(1000);
    await idle();
    expect(calls, "the timer finds nothing left to write").toHaveLength(3);
    expect(await savedHosts(s, P1)).toEqual(
      [a, b, c, d, e].map((r) => r!.host),
    );
  });

  it("a flush for one project does not drop another project's pending write", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a, b] = rows(2);
    saves.rowsChanged(P1, [a!], []);
    saves.rowsChanged(P2, [b!], []);
    await saves.flush(P1);
    expect(calls).toEqual([{ projectId: P1, hosts: [a!.host], removed: [] }]);
    await s.clock.advance(1000);
    await idle();
    expect(calls[1]).toEqual({ projectId: P2, hosts: [b!.host], removed: [] });
    expect(await savedHosts(s, P1)).toEqual([a!.host]);
    expect(await savedHosts(s, P2)).toEqual([b!.host]);
  });

  it("a later change of a host replaces the earlier one in the same write, and a removal wins over a row", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const live = new ResultStore();
    const a1 = apply(live, "example.com", plainCheck("a.example.com", 1));
    const a2 = apply(
      live,
      "example.com",
      plainCheck("a.example.com", 2),
      60_000,
    );
    const b = apply(live, "example.com", plainCheck("b.example.com"));
    saves.rowsChanged(P1, [a1, b], []);
    saves.rowsChanged(P1, [a2], []);
    saves.rowsChanged(P1, [], ["b.example.com"]);
    await saves.flush(P1);
    expect(calls).toEqual([
      { projectId: P1, hosts: ["a.example.com"], removed: ["b.example.com"] },
    ]);
    expect((await reopen(s).loadProject(P1)).store.all()).toEqual([a2]);
    // A row after its removal brings it back.
    saves.rowsChanged(P1, [], ["b.example.com"]);
    saves.rowsChanged(P1, [b], []);
    await saves.flush(P1);
    expect(calls[1]).toEqual({
      projectId: P1,
      hosts: ["b.example.com"],
      removed: [],
    });
  });

  it("writes of one project never overtake each other", async () => {
    const s = await setup();
    const { calls, gate } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const live = new ResultStore();
    const a1 = apply(live, "example.com", plainCheck("a.example.com", 1));
    const a2 = apply(
      live,
      "example.com",
      plainCheck("a.example.com", 2),
      60_000,
    );
    let open = (): void => {};
    gate.wait = new Promise<void>((resolve) => (open = resolve));
    saves.rowsChanged(P1, [a1], []);
    const first = saves.flush(P1);
    await idle();
    expect(calls).toHaveLength(1);
    gate.wait = undefined;
    saves.rowsChanged(P1, [a2], []);
    const second = saves.flush(P1);
    await idle();
    expect(calls, "the second write waits for the first").toHaveLength(1);
    open();
    await Promise.all([first, second]);
    expect(calls).toHaveLength(2);
    expect((await reopen(s).loadProject(P1)).store.all()).toEqual([a2]);
  });

  it("a write that fails never brings back a row that changed while it ran", async () => {
    const s = await setup();
    const { calls, gate } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const live = new ResultStore();
    const a1 = apply(live, "example.com", plainCheck("a.example.com", 1));
    const b = apply(live, "example.com", plainCheck("b.example.com"));
    const a2 = apply(
      live,
      "example.com",
      plainCheck("a.example.com", 2),
      60_000,
    );
    let open = (): void => {};
    gate.wait = new Promise<void>((resolve) => (open = resolve));
    s.db.failWhen = () => new Error("disk full");
    saves.rowsChanged(P1, [a1, b], []);
    const first = saves.flush(P1);
    await idle();
    gate.wait = undefined;
    saves.rowsChanged(P1, [a2], []);
    open();
    await first;
    s.db.failWhen = undefined;
    await saves.flush(P1);
    expect(calls[1]).toEqual({
      projectId: P1,
      hosts: ["a.example.com", "b.example.com"],
      removed: [],
    });
    const saved = (await reopen(s).loadProject(P1)).store;
    expect(saved.host("a.example.com")).toEqual(a2);
    expect(saved.host("b.example.com")).toEqual(b);
  });

  it("flush never throws: a failure goes to the log", async () => {
    const s = await setup();
    spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    s.db.failWhen = () => new Error("disk full");
    saves.rowsChanged(P1, rows(1), []);
    await expect(saves.flush()).resolves.toBeUndefined();
    expect(s.logs).toEqual(["Hirdman Radar: results could not be saved"]);
  });

  // --- Java ProjectStoreTest ---

  it("save now writes at once", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a] = rows(1);
    saves.rowsChanged(P1, [a!], []);
    await saves.flush(P1);
    expect(calls).toEqual([{ projectId: P1, hosts: [a!.host], removed: [] }]);
  });

  it("a finished job and unload write everything at once while another job runs", async () => {
    // Caido has no unload event; a finished job and a project switch flush every project.
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a, b] = rows(2);
    const [x] = rows(1, "example.org");
    saves.rowsChanged(P1, [a!], []);
    saves.rowsChanged(P1, [b!], []);
    saves.rowsChanged(P2, [x!], []);
    await saves.flush();
    expect(calls).toEqual([
      { projectId: P1, hosts: [a!.host, b!.host], removed: [] },
      { projectId: P2, hosts: [x!.host], removed: [] },
    ]);
    expect(await savedHosts(s, P1)).toEqual([a!.host, b!.host]);
    expect(await savedHosts(s, P2)).toEqual([x!.host]);
  });

  it("only changed domains are written again", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a, b] = rows(2);
    saves.rowsChanged(P1, [a!, b!], []);
    await saves.flush();
    saves.rowsChanged(P1, [b!], []);
    await saves.flush();
    await saves.flush();
    expect(calls).toEqual([
      { projectId: P1, hosts: [a!.host, b!.host], removed: [] },
      { projectId: P1, hosts: [b!.host], removed: [] },
    ]);
  });

  it("a failed save is logged and tried again", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a] = rows(1);
    s.db.failWhen = () => new Error("disk full");
    saves.rowsChanged(P1, [a!], []);
    await s.clock.advance(SAVE_DELAY_MS);
    await idle();
    expect(s.logs).toEqual(["Hirdman Radar: results could not be saved"]);
    expect((s.causes[0] as Error).message).toBe("disk full");
    s.db.failWhen = undefined;
    await s.clock.advance(RETRY_MS);
    await idle();
    expect(calls).toHaveLength(2);
    expect(await savedHosts(s, P1)).toEqual([a!.host]);
    expect(s.logs).toEqual([
      "Hirdman Radar: results could not be saved",
      "Hirdman Radar: results are saved again",
    ]);
  });

  it("period is thirty seconds, one second in Caido", () => {
    // Burp saved every 30 s because each save rewrote whole domains into the project file; a row upsert is cheap.
    expect(SAVE_DELAY_MS).toBe(1000);
    expect(RETRY_MS).toBe(60_000);
  });

  it("a save that keeps failing is logged once then every ten minutes and its end once", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a] = rows(1);
    s.db.failWhen = () => new Error("read-only database");
    saves.rowsChanged(P1, [a!], []);
    await s.clock.advance(SAVE_DELAY_MS);
    await idle();
    // Tried again every minute: eleven more tries, the last one ten minutes after the first.
    for (let i = 0; i < 11; i++) {
      await s.clock.advance(RETRY_MS);
      await idle();
    }
    expect(calls).toHaveLength(12);
    expect(s.logs).toEqual([
      "Hirdman Radar: results could not be saved",
      "Hirdman Radar: results could not be saved, still failing, 11 times",
    ]);
    expect(s.causes, "one stack, not one a try").toHaveLength(1);
    s.db.failWhen = undefined;
    await s.clock.advance(RETRY_MS);
    await idle();
    await s.clock.advance(RETRY_MS);
    await idle();
    expect(s.logs[2]).toBe("Hirdman Radar: results are saved again");
    expect(s.logs).toHaveLength(3);
    expect(calls, "nothing is left to write after it worked").toHaveLength(13);
    expect(await savedHosts(s, P1)).toEqual([a!.host]);
  });

  it("while a job runs a domain is written at most every five minutes, once a second in Caido", async () => {
    // Burp held a domain back for 5 minutes while a job ran; a row upsert is cheap, so Caido keeps its 1 s pace.
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const live = new ResultStore();
    for (let i = 0; i < 30; i++) {
      saves.rowsChanged(
        P1,
        [apply(live, "example.com", plainCheck(`h${i}.example.com`))],
        [],
      );
      await s.clock.advance(100);
      await idle();
    }
    expect(calls, "the first write of a domain is not held back").toHaveLength(
      3,
    );
    await s.clock.advance(1000);
    await idle();
    expect(calls).toHaveLength(3);
    expect(calls.flatMap((c) => c.hosts)).toHaveLength(30);
    expect(await savedHosts(s, P1)).toHaveLength(30);
  });

  it("while a job runs two hundred changed rows are written at once", async () => {
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    saves.rowsChanged(P1, rows(200), []);
    await s.clock.advance(SAVE_DELAY_MS);
    await idle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.hosts).toHaveLength(200);
  });

  it("a triage change is written at once while a job runs and other domains still wait", async () => {
    // Caido: a triage waits at most SAVE_DELAY_MS like every change; the job's other rows go in the same write.
    const s = await setup();
    const { calls } = spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const live = new ResultStore();
    const a = apply(live, "example.com", plainCheck("a.example.com"));
    const x = apply(live, "example.org", plainCheck("x.example.org"));
    saves.rowsChanged(P1, [a, x], []);
    await s.clock.advance(SAVE_DELAY_MS);
    await idle();
    live.triage(["a.example.com"], () => triage("DONE", "Checked by hand."));
    saves.rowsChanged(P1, [live.host("a.example.com")!], []);
    await s.clock.advance(SAVE_DELAY_MS);
    await idle();
    expect(calls[1]).toEqual({
      projectId: P1,
      hosts: ["a.example.com"],
      removed: [],
    });
    expect(
      (await reopen(s).loadProject(P1)).store.host("a.example.com")?.triage,
    ).toEqual(triage("DONE", "Checked by hand."));
  });

  // not ported: theLimitsDuringAJobAreFiveMinutesAndTwoHundredRows, Caido has no job throttle (SAVE_DELAY_MS is pinned above)
  // not ported: saveNowGoesThroughTheTimerWhenItRuns, Burp's timer thread; flush runs on the caller's promise
  // not ported: closeSavesWhatIsPendingAndStopsTheTimer, Caido has no unload event; flush is what a project switch calls

  // --- a failed load holds the project; a load that works lifts the hold ---

  /** A saved DONE row of a.example.com, and a Repo whose first load of P1 fails once. */
  async function heldProject(): Promise<{
    s: Setup;
    repo: Repo;
    store: ResultStore;
  }> {
    const s = await setup();
    const before = new ResultStore();
    apply(before, "example.com", plainCheck("a.example.com"));
    before.triage(["a.example.com"], () => triage("DONE", "by hand"));
    await s.repo.saveRows(P1, before.all(), []);
    let failures = 1;
    s.db.failReadWhen = (sql) =>
      sql.includes("row_json") && failures-- > 0
        ? new Error("database is locked")
        : undefined;
    const repo = reopen(s);
    const { store, loadFailed } = await repo.loadProject(P1);
    expect(loadFailed).toBe(true);
    return { s, repo, store };
  }

  it("rows queued while the project was held are dropped once a load works", async () => {
    const { s, repo, store } = await heldProject();
    const saves = new SaveScheduler(repo, s.clock);
    // A job checks the host again in the empty store of the failed load, and finds a new one.
    saves.rowsChanged(
      P1,
      [
        apply(store, "example.com", plainCheck("a.example.com", 9)),
        apply(store, "new.example.org", plainCheck("a.new.example.org")),
      ],
      [],
    );
    await s.clock.advance(500);
    const good = await repo.loadProject(P1);
    expect(good.store.host("a.example.com")?.triage).toEqual(
      triage("DONE", "by hand"),
    );
    await s.clock.advance(500);
    await idle();
    await saves.flush();
    const saved = (await reopen(s).loadProject(P1)).store;
    expect(saved.host("a.example.com")?.triage).toEqual(
      triage("DONE", "by hand"),
    );
    expect(saved.host("a.example.com")?.work).toBe(1);
    expect(saved.host("a.new.example.org")).toBeUndefined();
    // Rows of the new store save as usual.
    const recheck = apply(
      good.store,
      "example.com",
      plainCheck("a.example.com", 9),
    );
    saves.rowsChanged(P1, [recheck], []);
    await saves.flush();
    const after = (await reopen(s).loadProject(P1)).store.host("a.example.com");
    expect(after?.work).toBe(9);
    expect(after?.triage).toEqual(triage("DONE", "by hand"));
  });

  it("a write that started while the project was held is refused once a load works", async () => {
    const { s, repo, store } = await heldProject();
    const { gate } = spy(repo);
    const saves = new SaveScheduler(repo, s.clock);
    let open = (): void => {};
    gate.wait = new Promise<void>((resolve) => (open = resolve));
    saves.rowsChanged(
      P1,
      [apply(store, "new.example.org", plainCheck("a.new.example.org"))],
      [],
    );
    const writing = saves.flush(P1);
    await idle();
    gate.wait = undefined;
    await repo.loadProject(P1);
    open();
    await writing;
    expect(
      (await reopen(s).loadProject(P1)).store.host("a.new.example.org"),
    ).toBeUndefined();
    expect(saves.savingFails(P1)).toBe(false);
  });

  it("saving counts as failing for as long as the project is held, logged once", async () => {
    const { s, repo, store } = await heldProject();
    const saves = new SaveScheduler(repo, s.clock);
    saves.rowsChanged(
      P1,
      [apply(store, "example.com", plainCheck("a.example.com", 9))],
      [],
    );
    await saves.flush();
    expect(saves.savingFails(P1)).toBe(true);
    // A batch of new hosts only is written, but the held host's change is still lost.
    saves.rowsChanged(
      P1,
      [apply(store, "new.example.org", plainCheck("a.new.example.org"))],
      [],
    );
    await saves.flush();
    expect(saves.savingFails(P1)).toBe(true);
    saves.rowsChanged(
      P1,
      [apply(store, "example.com", plainCheck("a.example.com", 8))],
      [],
    );
    await saves.flush();
    expect(s.logs).toEqual([
      "Hirdman Radar: saved results could not be loaded",
      "Hirdman Radar: results could not be saved",
    ]);
    const good = await repo.loadProject(P1);
    expect(saves.savingFails(P1), "the hold is lifted").toBe(false);
    saves.rowsChanged(
      P1,
      [apply(good.store, "example.org", plainCheck("x.example.org"))],
      [],
    );
    await saves.flush();
    expect(s.logs.slice(2)).toEqual(["Hirdman Radar: results are saved again"]);
    expect(saves.savingFails(P1)).toBe(false);
  });

  it("a failure of one project does not hold back another", async () => {
    const s = await setup();
    spy(s.repo);
    const saves = new SaveScheduler(s.repo, s.clock);
    const [a] = rows(1);
    const [x] = rows(1, "example.org");
    s.db.failWhen = (sql) =>
      sql.includes(`'${P1}'`) ? new Error("disk full") : undefined;
    saves.rowsChanged(P1, [a!], []);
    saves.rowsChanged(P2, [x!], []);
    await saves.flush();
    expect(await savedHosts(s, P2)).toEqual([x!.host]);
    expect(await savedHosts(s, P1)).toEqual([]);
    expect(s.logs).toEqual(["Hirdman Radar: results could not be saved"]);
  });
});
