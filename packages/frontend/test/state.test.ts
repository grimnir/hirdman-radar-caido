/* eslint-disable compat/compat -- tests run in Node */
import { PRIVATE_HINT } from "core";
import type { ProjectDto, Snapshot } from "shared";
import { describe, expect, it } from "vitest";

import {
  blockedReason,
  useRadarState,
  withoutProject,
} from "../src/state/radar-state";
import { NO_PROJECT_HINT } from "../src/texts";

import {
  FakeSdk,
  project,
  PROJECT_A,
  PROJECT_B,
  row,
  settle,
  snapshot,
} from "./fakes/fake-sdk";

const NOW = Date.parse("2026-11-30T12:00:00Z");

async function loaded(fake: FakeSdk) {
  const radar = useRadarState(fake.sdk, () => NOW);
  await settle();
  return radar;
}

describe("useRadarState", () => {
  it("loads the snapshot on start", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({ rows: [row("a.example.com", 2)], pluginVersion: "0.3.0" });
    const radar = await loaded(fake);
    expect(fake.argsOf("snapshot")).toHaveLength(1);
    expect(radar.state.loaded).toBe(true);
    expect([...radar.state.rows.keys()]).toEqual(["a.example.com"]);
    expect(radar.state.rows.get("a.example.com")?.cells.Infostealer).toBe("2");
    expect(radar.state.pluginVersion).toBe("0.3.0");
  });

  it("applies row deltas without a full reload", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({ rows: [row("a.example.com"), row("b.example.com")] });
    const radar = await loaded(fake);

    fake.emit("radar:rows", {
      projectId: PROJECT_A,
      rows: [row("a.example.com", 7), row("c.example.com")],
      removed: ["b.example.com"],
    });
    await settle();

    expect(fake.argsOf("snapshot")).toHaveLength(1);
    expect([...radar.state.rows.keys()].sort()).toEqual([
      "a.example.com",
      "c.example.com",
    ]);
    expect(radar.state.rows.get("a.example.com")?.cells.Infostealer).toBe("7");
  });

  it("ignores row deltas of another project", async () => {
    const fake = new FakeSdk();
    const radar = await loaded(fake);
    fake.emit("radar:rows", {
      projectId: PROJECT_B,
      rows: [row("x.example.org")],
      removed: [],
    });
    await settle();
    expect(radar.state.rows.size).toBe(0);
  });

  it("reloads the snapshot on project change with an id and ignores the event without", async () => {
    const fake = new FakeSdk();
    const radar = await loaded(fake);
    expect(fake.argsOf("snapshot")).toHaveLength(1);

    fake.changeProject(undefined);
    await settle();
    expect(fake.argsOf("snapshot")).toHaveLength(1);

    fake.handlers.snapshot = () =>
      snapshot({
        project: project({ projectId: PROJECT_B, projectName: "Beta" }),
        rows: [row("b.example.org")],
      });
    fake.changeProject(PROJECT_B);
    await settle();
    expect(fake.argsOf("snapshot")).toHaveLength(2);
    expect(radar.state.project.projectId).toBe(PROJECT_B);
    expect([...radar.state.rows.keys()]).toEqual(["b.example.org"]);
  });

  it("reloads the snapshot on radar:project and shows the new project at once", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => snapshot({ rows: [row("a.example.com")] });
    const radar = await loaded(fake);

    let answer: (s: Snapshot) => void = () => undefined;
    fake.handlers.snapshot = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    fake.emit("radar:project", project({ projectId: PROJECT_B }));
    await settle();
    // The other project's rows are gone before its snapshot arrives.
    expect(radar.state.project.projectId).toBe(PROJECT_B);
    expect(radar.state.rows.size).toBe(0);
    expect(radar.state.loaded).toBe(false);

    answer(
      snapshot({
        project: project({ projectId: PROJECT_B }),
        rows: [row("b.example.org")],
      }),
    );
    await settle();
    expect(fake.argsOf("snapshot")).toHaveLength(2);
    expect(radar.state.loaded).toBe(true);
    expect([...radar.state.rows.keys()]).toEqual(["b.example.org"]);
  });

  it("keeps the rows while the same project's switch changes", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => snapshot({ rows: [row("a.example.com")] });
    const radar = await loaded(fake);
    fake.handlers.snapshot = () => new Promise(() => undefined);
    fake.emit("radar:project", project({ private: true, savingFails: true }));
    await settle();
    expect(radar.state.private).toBe(true);
    expect(radar.state.project.savingFails).toBe(true);
    expect(radar.state.rows.size).toBe(1);
  });

  it("late row deltas of the old project do not refill the rows once Caido opens another", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => snapshot({ rows: [row("a.example.com")] });
    const radar = await loaded(fake);
    fake.handlers.snapshot = () => new Promise(() => undefined);
    fake.changeProject(PROJECT_B);
    await settle();
    expect(radar.state.project.projectId).toBe(PROJECT_B);
    expect(radar.state.loaded).toBe(false);
    fake.emit("radar:rows", {
      projectId: PROJECT_A,
      rows: [row("late.example.com")],
      removed: [],
    });
    await settle();
    expect(radar.state.rows.size).toBe(0);
  });

  it("uses only the newest of two snapshots", async () => {
    const fake = new FakeSdk();
    const radar = await loaded(fake);
    const answers: ((s: Snapshot) => void)[] = [];
    fake.handlers.snapshot = () =>
      new Promise((resolve) => {
        answers.push(resolve);
      });
    fake.changeProject(PROJECT_B);
    fake.changeProject(PROJECT_A);
    await settle();
    answers[1]?.(snapshot({ rows: [row("new.example.com")] }));
    await settle();
    answers[0]?.(
      snapshot({
        project: project({ projectId: PROJECT_B }),
        rows: [row("old.example.org")],
      }),
    );
    await settle();
    expect([...radar.state.rows.keys()]).toEqual(["new.example.com"]);
    expect(radar.state.project.projectId).toBe(PROJECT_A);
  });

  it("follows the jobs, meta, pending and domains events", async () => {
    const fake = new FakeSdk();
    const radar = await loaded(fake);
    fake.emit("radar:jobs", { jobs: [], otherProjectJobs: 2 });
    fake.emit("radar:meta", {
      line: {
        text: "Free limits: up to 50 hosts per check and 300 per hour from your address.",
        tryAgain: false,
        links: [],
      },
      footer: "Counts only.",
    });
    fake.emit("radar:pending", {
      projects: [{ projectId: PROJECT_B, findings: 3, ifInScope: 0 }],
    });
    fake.emit("radar:domains", {
      projectId: PROJECT_A,
      domains: [{ domain: "example.com", history: { entries: [] } }],
    });
    await settle();
    expect(radar.state.jobs.otherProjectJobs).toBe(2);
    expect(radar.state.meta.line.text).toContain("Free limits");
    expect(radar.state.pending.projects[0]?.findings).toBe(3);
    expect([...radar.state.domains.keys()]).toEqual(["example.com"]);
  });

  it("a failed snapshot is told in a toast", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => Promise.reject(new Error("not wired"));
    const radar = await loaded(fake);
    expect(radar.state.loaded).toBe(false);
    expect(fake.toasts).toEqual([
      {
        message: "Hirdman Radar could not load the page: not wired",
        variant: "error",
      },
    ]);
  });

  it("saved settings replace the shown ones", async () => {
    const fake = new FakeSdk();
    const radar = await loaded(fake);
    fake.handlers.setOptions = (o) => ({
      ...radar.state.options,
      ...o,
    });
    await radar.setOptions({ attempts: 3 });
    expect(fake.argsOf("setOptions")).toEqual([[{ attempts: 3 }]]);
    expect(radar.state.options.attempts).toBe(3);
  });

  it("open settings shows the settings on the plugin page", async () => {
    const fake = new FakeSdk();
    const radar = await loaded(fake);
    radar.openSettings();
    expect(radar.state.view).toBe("settings");
    expect(fake.goTo).toEqual(["/hirdman-radar"]);
  });
});

describe("withoutProject and blockedReason", () => {
  const none: ProjectDto = {
    private: false,
    loadFailed: false,
    savingFails: false,
    privateSaveFailed: false,
    switchLoadFailed: false,
  };
  it("a project missing from a loaded page is no project; before the load it is not", () => {
    expect(withoutProject({ loaded: true, project: none })).toBe(true);
    expect(withoutProject({ loaded: false, project: none })).toBe(false);
    expect(withoutProject({ loaded: true, project: project() })).toBe(false);
  });

  it("no project is named before Private, and an open project is not blocked", () => {
    expect(blockedReason({ loaded: true, private: false, project: none })).toBe(
      NO_PROJECT_HINT,
    );
    expect(blockedReason({ loaded: true, private: true, project: none })).toBe(
      NO_PROJECT_HINT,
    );
    expect(
      blockedReason({ loaded: true, private: true, project: project() }),
    ).toBe(PRIVATE_HINT);
    expect(
      blockedReason({ loaded: false, private: false, project: none }),
    ).toBeUndefined();
    expect(
      blockedReason({ loaded: true, private: false, project: project() }),
    ).toBeUndefined();
  });
});
