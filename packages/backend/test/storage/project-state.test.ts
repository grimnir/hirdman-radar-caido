/* eslint-disable compat/compat -- tests run in Node */
import { describe, expect, it } from "vitest";

import { ProjectSwitch } from "../../src/services/project-state";

import { P1, P2, reopen, setup } from "./samples";

// Ports Java ProjectSwitchTest: the "Private project" switch. Burp kept it in the project file; Caido's database is
// shared by every project, so it is the private column of the project's row.

describe("project state", () => {
  it("Private defaults to off and is per project", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    expect(await states.load(P1)).toBe(false);
    expect(await states.load(P2)).toBe(false);
    await states.setPrivate(P1, true);
    expect(states.isPrivate(P1)).toBe(true);
    expect(states.isPrivate(P2)).toBe(false);
    const again = new ProjectSwitch(reopen(s));
    expect(await again.load(P1)).toBe(true);
    expect(await again.load(P2)).toBe(false);
    expect((await s.repo.projectState(P2)).private).toBe(false);
  });

  it("on until the project turns it off and the project file remembers", async () => {
    // Java's switch is "off" (Private) for a project; ticked here means Private.
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    expect(states.isPrivate(P1)).toBe(false);
    await states.setPrivate(P1, true);
    expect(states.isPrivate(P1)).toBe(true);
    expect(s.db.rows("project_state")).toEqual([
      {
        project_id: P1,
        private: 1,
        scope_id: null,
        state_json: '{"runningServerJobs":[]}',
      },
    ]);
    expect(await new ProjectSwitch(reopen(s)).load(P1)).toBe(true);
    await states.setPrivate(P1, false);
    expect(await new ProjectSwitch(reopen(s)).load(P1)).toBe(false);
  });

  it("listeners hear every change whoever makes it", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    const heard: [string, boolean][] = [];
    states.addListener((projectId, value) => heard.push([projectId, value]));
    await states.setPrivate(P1, true);
    await states.setPrivate(P1, true);
    await states.setPrivate(P1, false);
    await states.setPrivate(P2, true);
    expect(heard, "a set to the same value is no change").toEqual([
      [P1, true],
      [P1, false],
      [P2, true],
    ]);
  });

  it("a project not loaded yet counts as Private, so nothing is sent before its switch is known", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    expect(states.isPrivate(P1)).toBe(true);
    await states.load(P1);
    expect(states.isPrivate(P1)).toBe(false);
  });

  it("ticking Private takes effect before it is saved, and a failed save rejects", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    s.db.failWhen = () => new Error("disk full");
    const saving = states.setPrivate(P1, true);
    expect(states.isPrivate(P1)).toBe(true);
    await expect(saving).rejects.toThrow("disk full");
    expect(states.isPrivate(P1), "the switch stays as ticked").toBe(true);
  });

  it("a tick whose save fails is still heard, as the switch in memory changed", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    const heard: [string, boolean][] = [];
    states.addListener((projectId, v) => heard.push([projectId, v]));
    s.db.failWhen = () => new Error("disk full");
    await expect(states.setPrivate(P1, true)).rejects.toThrow("disk full");
    expect(heard).toEqual([[P1, true]]);
    expect(states.isPrivate(P1)).toBe(true);
    s.db.failWhen = undefined;
    // Saved now: the listeners already heard it.
    await states.setPrivate(P1, true);
    expect(heard).toEqual([[P1, true]]);
    expect((await s.repo.projectState(P1)).private).toBe(true);
  });

  it("a tick whose save failed stays Private across loads until a save works", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    s.db.failWhen = () => new Error("disk full");
    await expect(states.setPrivate(P1, true)).rejects.toThrow("disk full");
    s.db.failWhen = undefined;
    // The user switches to another project and back: the stored switch is still off.
    await states.load(P2);
    expect(await states.load(P1)).toBe(true);
    expect(states.isPrivate(P1)).toBe(true);
    expect((await s.repo.projectState(P1)).private).toBe(false);
    // Unticking and saving it works: the load reads the database again.
    await states.setPrivate(P1, false);
    expect(await states.load(P1)).toBe(false);
  });

  it("a later save of the failed tick clears what was pending", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    s.db.failWhen = () => new Error("disk full");
    await expect(states.setPrivate(P1, true)).rejects.toThrow("disk full");
    s.db.failWhen = undefined;
    await states.setPrivate(P1, true);
    // Changed in the database since (by a later version, say): a load now follows the database.
    await s.repo.setProjectState(P1, { private: false });
    expect(await states.load(P1)).toBe(false);
  });

  it("an untick whose save fails is heard and the next load follows the database", async () => {
    const s = await setup();
    await s.repo.setProjectState(P1, { private: true });
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    const heard: boolean[] = [];
    states.addListener((_, v) => heard.push(v));
    s.db.failWhen = () => new Error("disk full");
    await expect(states.setPrivate(P1, false)).rejects.toThrow("disk full");
    expect(heard).toEqual([false]);
    s.db.failWhen = undefined;
    expect(await states.load(P1), "the saved switch is still on").toBe(true);
    expect(heard, "the page hears it is Private again").toEqual([false, true]);
    expect(await states.load(P1)).toBe(true);
    expect(heard, "a load that changes nothing is not heard").toEqual([
      false,
      true,
    ]);
  });

  it("a listener that throws does not stop the others and goes to the log", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    const heard: boolean[] = [];
    states.addListener(() => {
      throw new Error("page broke");
    });
    const stop = states.addListener((_, value) => heard.push(value));
    await states.setPrivate(P1, true);
    stop();
    await states.setPrivate(P1, false);
    expect(heard).toEqual([true]);
    expect(s.logs).toEqual([
      "Hirdman Radar: a listener of the Private switch failed",
      "Hirdman Radar: a listener of the Private switch failed",
    ]);
  });

  it("ticking Private while the project's switch is loading keeps it ticked", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    const heard: boolean[] = [];
    states.addListener((_, v) => heard.push(v));
    const loading = states.load(P1);
    const ticking = states.setPrivate(P1, true);
    expect(states.isPrivate(P1)).toBe(true);
    await Promise.all([loading, ticking]);
    expect(states.isPrivate(P1)).toBe(true);
    expect(heard).toEqual([true]);
    expect((await s.repo.projectState(P1)).private).toBe(true);
  });

  it("a load started after a tick reads the ticked switch", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    await states.load(P1);
    const ticking = states.setPrivate(P1, true);
    const loading = states.load(P1);
    expect(states.isPrivate(P1)).toBe(true);
    await Promise.all([ticking, loading]);
    expect(states.isPrivate(P1)).toBe(true);
  });

  it("unticking Private during a load keeps the newest choice", async () => {
    const s = await setup();
    await s.repo.setProjectState(P1, { private: true });
    const states = new ProjectSwitch(s.repo);
    const loading = states.load(P1);
    const unticking = states.setPrivate(P1, false);
    await Promise.all([loading, unticking]);
    expect(states.isPrivate(P1)).toBe(false);
    expect((await s.repo.projectState(P1)).private).toBe(false);
  });

  it("a set on a project not loaded yet is a change only when the saved switch differs", async () => {
    const s = await setup();
    await s.repo.setProjectState(P1, { private: true });
    const states = new ProjectSwitch(s.repo);
    const heard: [string, boolean][] = [];
    states.addListener((projectId, v) => heard.push([projectId, v]));
    await states.setPrivate(P1, true);
    await states.setPrivate(P2, false);
    expect(heard, "both already held that value").toEqual([]);
    await states.setPrivate(P2, true);
    expect(heard).toEqual([[P2, true]]);
  });

  it("quick sets on a project not loaded yet are heard in order and end as the last one", async () => {
    const s = await setup();
    const states = new ProjectSwitch(s.repo);
    const heard: boolean[] = [];
    states.addListener((_, v) => heard.push(v));
    await Promise.all([
      states.setPrivate(P1, true),
      states.setPrivate(P1, false),
      states.setPrivate(P1, true),
    ]);
    expect(heard).toEqual([true, false, true]);
    expect(states.isPrivate(P1)).toBe(true);
    expect((await s.repo.projectState(P1)).private).toBe(true);
  });
});
