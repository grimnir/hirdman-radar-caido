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
});
