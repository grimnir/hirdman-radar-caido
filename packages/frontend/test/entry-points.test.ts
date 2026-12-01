/* eslint-disable compat/compat -- tests run in Node */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { hostResult, QUIET_HOSTS } from "core";
import PrimeVue from "primevue/config";
import type { RowDto, ScopeCheckDto, Snapshot } from "shared";
import { describe, expect, it } from "vitest";
import type { Component } from "vue";

import { registerCommands } from "../src/caido/commands";
import { COMMAND_IDS, registerMenus } from "../src/caido/menus";
import { followScope } from "../src/caido/scope";
import { markSitemap } from "../src/caido/sitemap";
import { registerViewMode } from "../src/caido/view-mode";
import { init } from "../src/index";
import { PAGE_PATH, type Radar, useRadarState } from "../src/state/radar-state";
import {
  CMD_CHECK,
  CMD_FIND,
  CMD_IMPORT,
  CMD_PRIVATE,
  CMD_SETTINGS,
  CMD_SHOW,
  NO_HOSTS,
  NO_PROJECT_HINT,
  NOT_LOADED,
  PRIVATE_REFUSED,
  SCOPE_LABEL,
  SCOPE_RELOAD_NOTE,
  scopeQuestion,
  siteMapNote,
  VIEW_PRIVATE,
  VIEW_QUEUED,
} from "../src/texts";
import RadarPage from "../src/views/RadarPage.vue";

import {
  FakeSdk,
  project,
  PROJECT_A,
  row,
  settle,
  snapshot,
} from "./fakes/fake-sdk";
import { fakeLayout } from "./fakes/layout";

// Ports of the cases of Java RadarMenuTest, RadarHotKeysTest, RadarEditorTest and ScopeCheckButtonTest that apply in
// Caido. The menu and the shortcuts reach the same commands, so a command is run with the context Caido would give it.
// Caido's menu cannot disable an item or change its label, so a Private project is refused by the command itself, with
// the reason in a toast.

const SRC = path.resolve(__dirname, "../src");
const NOW = Date.parse("2026-11-30T12:00:00Z");

interface Setup {
  fake: FakeSdk;
  radar: Radar;
}

async function setup(
  rows: RowDto[] = [],
  over: Partial<Snapshot> = {},
  fake = new FakeSdk(),
  snapshotArrives = true,
): Promise<Setup> {
  if (snapshotArrives)
    fake.handlers.snapshot = () => snapshot({ rows, ...over });
  fake.handlers.hostFacts = (host) => rows.find((r) => r.result.host === host);
  const radar = useRadarState(fake.sdk, () => NOW);
  registerMenus(fake.sdk);
  registerCommands(radar);
  followScope(radar);
  markSitemap(radar);
  registerViewMode(radar);
  await settle();
  return { fake, radar };
}

const requestMeta = (host: string) => ({
  id: "1",
  host,
  port: 443,
  path: "/",
  query: "",
  isTls: true,
  streamId: undefined,
});

const rowCtx = (...hosts: string[]) => ({
  type: "RequestRowContext",
  requests: hosts.map(requestMeta),
});
const requestCtx = (host: string) => ({
  type: "RequestContext",
  request: { ...requestMeta(host), raw: "GET / HTTP/1.1" },
  selection: "",
});
const responseCtx = (host: string) => ({
  type: "ResponseContext",
  request: requestMeta(host),
  response: {
    id: "2",
    raw: "HTTP/1.1 200 OK",
    statusCode: 200,
    roundtripTime: 1,
  },
  selection: "",
});
const BASE = { type: "BaseContext" };

async function run(s: Setup, id: string, context: unknown): Promise<void> {
  const c = s.fake.commands.get(id);
  if (c === undefined) throw new Error(`command ${id} is not registered`);
  await c.run(context);
  await settle();
}

const sent = (fake: FakeSdk): number =>
  fake.argsOf("checkHosts").length +
  fake.argsOf("findAndCheck").length +
  fake.argsOf("findSubdomains").length +
  fake.argsOf("checkInScope").length;

describe("registration, RadarMenuTest and RadarHotKeysTest", () => {
  it("init registers the commands, the three menus, the palette, the shortcuts, the view modes and the scope follow", async () => {
    const fake = new FakeSdk();
    fake.scope = { id: "scope-1" };
    init(fake.sdk);
    await settle();
    expect([...fake.commands.values()].map((c) => c.name)).toEqual([
      CMD_CHECK,
      CMD_FIND,
      CMD_SHOW,
      SCOPE_LABEL,
      CMD_IMPORT,
      CMD_SETTINGS,
      CMD_PRIVATE,
    ]);
    expect(fake.palette).toEqual([...fake.commands.keys()]);
    for (const type of ["RequestRow", "Request", "Response"]) {
      expect(
        fake.menuItems.filter((m) => m.type === type).map((m) => m.commandId),
      ).toEqual([COMMAND_IDS.check, COMMAND_IDS.find, COMMAND_IDS.show]);
    }
    expect(fake.menuItems).toHaveLength(9);
    expect(fake.viewModes.map((v) => v.where).sort()).toEqual([
      "automate",
      "findings",
      "httpHistory",
      "replay",
      "sitemap",
    ]);
    expect(fake.argsOf("setScope")).toEqual([["scope-1"]]);
  });

  it("the shortcuts are Ctrl+Alt+Shift+R, T and Y with the actions of RadarHotKeys", async () => {
    const { fake } = await setup();
    expect(fake.shortcuts).toEqual([
      { commandId: COMMAND_IDS.check, keys: ["Control", "Alt", "Shift", "R"] },
      { commandId: COMMAND_IDS.show, keys: ["Control", "Alt", "Shift", "T"] },
      { commandId: COMMAND_IDS.find, keys: ["Control", "Alt", "Shift", "Y"] },
    ]);
  });
});

describe("the context menus, RadarMenuTest", () => {
  it("row menu over three requests of two hosts checks the two hosts", async () => {
    const s = await setup();
    await run(
      s,
      COMMAND_IDS.check,
      rowCtx("a.example.com", "b.example.org", "a.example.com"),
    );
    expect(s.fake.argsOf("checkHosts")).toEqual([
      [["a.example.com", "b.example.org"], false],
    ]);
  });

  it("repeatedHostsAreTakenOnce and names are normalized, IPs are not sent", async () => {
    const s = await setup();
    await run(
      s,
      COMMAND_IDS.check,
      rowCtx("A.Example.com", "a.example.com.", "10.0.0.1", "vpn.example.com"),
    );
    expect(s.fake.argsOf("checkHosts")).toEqual([
      [["a.example.com", "vpn.example.com"], false],
    ]);
  });

  it("a request and a response take the host of their request", async () => {
    const s = await setup();
    await run(s, COMMAND_IDS.check, requestCtx("a.example.com"));
    await run(s, COMMAND_IDS.check, responseCtx("b.example.com"));
    expect(s.fake.argsOf("checkHosts")).toEqual([
      [["a.example.com"], false],
      [["b.example.com"], false],
    ]);
  });

  it("aHugeSelectionStopsAtAThousandHosts", async () => {
    const s = await setup();
    const hosts = Array.from({ length: 1500 }, (_, i) => `h${i}.example.com`);
    await run(s, COMMAND_IDS.check, rowCtx(...hosts));
    // More than the quiet limit: the question comes first and nothing is sent.
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
    expect(s.radar.state.ask?.question).toContain("1000");
    s.radar.answer(true);
    await settle();
    const sentHosts = s.fake.argsOf("checkHosts")[0]?.[0] as string[];
    expect(sentHosts).toHaveLength(1000);
  });

  it("checkingMoreHostsThanOneServerCheckAsksFirst, and the page opens to show the question", async () => {
    const s = await setup();
    const hosts = Array.from(
      { length: QUIET_HOSTS + 1 },
      (_, i) => `h${i}.example.com`,
    );
    await run(s, COMMAND_IDS.check, rowCtx(...hosts));
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
    expect(s.radar.state.ask).toBeDefined();
    expect(s.fake.goTo).toEqual([PAGE_PATH]);
    s.radar.answer(false);
    await settle();
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
  });

  it("nothing to send says so and sends nothing", async () => {
    const s = await setup();
    await run(s, COMMAND_IDS.check, rowCtx("10.0.0.1"));
    expect(sent(s.fake)).toBe(0);
    expect(s.fake.toasts.map((t) => t.message)).toEqual([NO_HOSTS]);
  });

  it("findChecksTheDomainOfTheFirstSelectedHost", async () => {
    const s = await setup();
    await run(
      s,
      COMMAND_IDS.find,
      rowCtx("vpn.a.example.co.uk", "x.example.org"),
    );
    expect(s.fake.argsOf("findAndCheck")).toEqual([["example.co.uk", false]]);
    expect(s.radar.state.domain).toBe("example.co.uk");
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
  });

  it("a failed job start is told in a toast", async () => {
    const s = await setup();
    s.fake.handlers.findAndCheck = () => Promise.reject(new Error("busy"));
    await run(s, COMMAND_IDS.find, requestCtx("a.example.com"));
    expect(s.fake.toasts.at(-1)?.message).toContain("busy");
  });

  it("showSelectsTheHostsInThePage, also for hosts of a Private project", async () => {
    const s = await setup([row("a.example.com"), row("b.example.com")], {
      project: project({ private: true }),
    });
    await run(
      s,
      COMMAND_IDS.show,
      rowCtx("b.example.com", "x.unknown.example.org"),
    );
    expect(s.radar.state.domain).toBe("example.com");
    expect(s.radar.state.selected).toEqual(["b.example.com"]);
    expect(s.fake.goTo).toEqual([PAGE_PATH]);
    expect(sent(s.fake)).toBe(0);
    expect(s.fake.toasts).toEqual([]);
  });

  it("showing a host without a row opens the page and changes nothing else", async () => {
    const s = await setup([row("a.example.com")]);
    await run(s, COMMAND_IDS.show, rowCtx("10.0.0.1"));
    expect(s.fake.goTo).toEqual([PAGE_PATH]);
    expect(s.radar.state.domain).toBeUndefined();
    expect(s.radar.state.selected).toEqual([]);
  });
});

describe("the plugin page's selection", () => {
  async function page(): Promise<{ s: Setup; w: VueWrapper }> {
    const s = await setup(
      [
        row("a.example.com"),
        row("b.example.com"),
        {
          result: hostResult({
            host: "c.example.org",
            domain: "example.org",
            status: "CHECKED",
            checkedAt: NOW,
          }),
          marks: {},
        },
      ],
      { noticeSeen: true },
    );
    const w = mount(RadarPage, {
      props: { radar: s.radar },
      attachTo: document.body,
      global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
    });
    await settle();
    return { s, w };
  }
  const rows = (w: VueWrapper) =>
    w
      .findAll("tbody tr[role=row]")
      .map((r) => r.find('[data-col="Host"]').text());

  it("the hosts the user selects are the state the shortcuts act on", async () => {
    const restore = fakeLayout();
    const { s, w } = await page();
    s.radar.state.domain = "example.com";
    await settle();
    const tr = w
      .findAll("tbody tr[role=row]")
      .find((r) => r.find('[data-col="Host"]').text() === "b.example.com");
    await tr?.trigger("click");
    await settle();
    expect(s.radar.state.selected).toEqual(["b.example.com"]);
    w.unmount();
    restore();
  });

  it("Show in Hirdman Radar shows the domain and selects the hosts in the table", async () => {
    const restore = fakeLayout();
    const { s, w } = await page();
    await run(s, COMMAND_IDS.show, rowCtx("b.example.com", "a.example.com"));
    expect(rows(w)).toEqual(["a.example.com", "b.example.com"]);
    // The table keeps its own order for a selection.
    expect(s.radar.state.selected).toEqual(["a.example.com", "b.example.com"]);
    expect(w.findAll("tbody tr[role=row][aria-selected=true]")).toHaveLength(2);
    w.unmount();
    restore();
  });
});

describe("the shortcuts, RadarHotKeysTest", () => {
  it("shortcut outside the plugin page opens it and sends nothing", async () => {
    const s = await setup([row("a.example.com")]);
    s.radar.state.selected = ["a.example.com"];
    s.fake.changePage("/replay");
    for (const id of [COMMAND_IDS.check, COMMAND_IDS.find, COMMAND_IDS.show]) {
      await run(s, id, BASE);
    }
    expect(s.fake.goTo).toEqual([PAGE_PATH, PAGE_PATH, PAGE_PATH]);
    expect(sent(s.fake)).toBe(0);
    expect(s.fake.toasts).toEqual([]);
  });

  it("a page Caido has not told about yet counts as another page", async () => {
    const s = await setup([row("a.example.com")]);
    s.radar.state.selected = ["a.example.com"];
    await run(s, COMMAND_IDS.check, BASE);
    expect(sent(s.fake)).toBe(0);
    expect(s.fake.goTo).toEqual([PAGE_PATH]);
  });

  it("checkSendsTheSelectedHostsAsTheMenuDoes on the plugin page", async () => {
    const s = await setup([row("vpn.example.com"), row("a.example.com")]);
    s.fake.changePage(PAGE_PATH);
    s.radar.state.selected = ["vpn.example.com", "a.example.com"];
    await run(s, COMMAND_IDS.check, BASE);
    expect(s.fake.argsOf("checkHosts")).toEqual([
      [["vpn.example.com", "a.example.com"], false],
    ]);
  });

  it("find checks the domain of the first selected host on the plugin page", async () => {
    const s = await setup([row("a.example.com")]);
    s.fake.changePage(PAGE_PATH);
    s.radar.state.selected = ["a.example.com"];
    await run(s, COMMAND_IDS.find, BASE);
    expect(s.fake.argsOf("findAndCheck")).toEqual([["example.com", false]]);
  });

  it("show selects the hosts on the plugin page", async () => {
    const s = await setup([row("a.example.com")]);
    s.fake.changePage(PAGE_PATH);
    s.radar.state.selected = ["a.example.com"];
    await run(s, COMMAND_IDS.show, BASE);
    expect(s.radar.state.selected).toEqual(["a.example.com"]);
    expect(s.radar.state.domain).toBe("example.com");
  });

  it("nothingSelectedDoesNothing on the plugin page beyond saying so", async () => {
    const s = await setup([row("a.example.com")]);
    s.fake.changePage(PAGE_PATH);
    await run(s, COMMAND_IDS.check, BASE);
    await run(s, COMMAND_IDS.find, BASE);
    expect(sent(s.fake)).toBe(0);
    expect(s.fake.toasts.map((t) => t.message)).toEqual([NO_HOSTS, NO_HOSTS]);
  });

  it("the shortcut comes back to the plugin page when Caido leaves it", async () => {
    const s = await setup([row("a.example.com")]);
    s.radar.state.selected = ["a.example.com"];
    s.fake.changePage(PAGE_PATH);
    s.fake.changePage("/http-history");
    await run(s, COMMAND_IDS.check, BASE);
    expect(sent(s.fake)).toBe(0);
  });
});

describe("a Private project, RadarMenuTest and RadarHotKeysTest", () => {
  it("aPrivateProjectRefusesTheChecks from every entry point and says why", async () => {
    const s = await setup([row("a.example.com")], {
      project: project({ private: true }),
    });
    s.fake.changePage(PAGE_PATH);
    s.radar.state.selected = ["a.example.com"];
    s.fake.handlers.checkInScope = (): ScopeCheckDto => ({
      hosts: ["a.example.com"],
      recent: 0,
      internal: 0,
    });
    const contexts = [
      rowCtx("a.example.com"),
      requestCtx("a.example.com"),
      responseCtx("a.example.com"),
      BASE,
    ];
    for (const id of [COMMAND_IDS.check, COMMAND_IDS.find]) {
      for (const c of contexts) await run(s, id, c);
    }
    await run(s, COMMAND_IDS.scope, BASE);
    expect(sent(s.fake)).toBe(0);
    expect(s.fake.toasts.map((t) => t.message)).toEqual(
      Array(9).fill(PRIVATE_REFUSED),
    );
  });

  it("without a Caido project every command that checks says so and sends nothing", async () => {
    const s = await setup([], {
      project: {
        private: false,
        loadFailed: false,
        savingFails: false,
        privateSaveFailed: false,
        switchLoadFailed: false,
      },
    });
    s.fake.changePage(PAGE_PATH);
    for (const id of [COMMAND_IDS.check, COMMAND_IDS.find, COMMAND_IDS.scope]) {
      await run(s, id, rowCtx("a.example.com"));
    }
    await run(s, COMMAND_IDS.private, BASE);
    expect(sent(s.fake)).toBe(0);
    expect(s.fake.toasts.map((t) => t.message)).toEqual(
      Array(4).fill(NO_PROJECT_HINT),
    );
  });

  it("a project that has not loaded yet is treated as Private", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => new Promise(() => undefined);
    const s = await setup([], {}, fake, false);
    await run(s, COMMAND_IDS.check, rowCtx("a.example.com"));
    expect(sent(fake)).toBe(0);
    expect(fake.toasts.map((t) => t.message)).toEqual([NOT_LOADED]);
  });

  it("Private ticked while a question waits closes it and the answer sends nothing", async () => {
    const s = await setup();
    const hosts = Array.from(
      { length: QUIET_HOSTS + 1 },
      (_, i) => `h${i}.example.com`,
    );
    await run(s, COMMAND_IDS.check, rowCtx(...hosts));
    await s.radar.setPrivate(true);
    s.radar.answer(true);
    await settle();
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
  });

  it("the Private project command switches the box and says what it did", async () => {
    const s = await setup();
    await run(s, COMMAND_IDS.private, BASE);
    expect(s.fake.argsOf("setPrivate")).toEqual([[true]]);
    expect(s.fake.toasts).toHaveLength(1);
    expect(s.fake.toasts[0]?.message).toContain("Private project is on");
  });

  it("the settings command opens the settings on the plugin page", async () => {
    const s = await setup();
    await run(s, COMMAND_IDS.settings, BASE);
    expect(s.radar.state.view).toBe("settings");
    expect(s.fake.goTo).toEqual([PAGE_PATH]);
  });

  it("the import command is registered; Import JSON opens the file chooser (export.test.ts)", async () => {
    const s = await setup();
    expect(s.fake.commands.get(COMMAND_IDS.importJson)?.name).toBe(CMD_IMPORT);
    expect(sent(s.fake)).toBe(0);
  });
});

describe("Check in-scope hosts, ScopeCheckButtonTest", () => {
  it("asks with the counts, opens the page for the question, then queues", async () => {
    const s = await setup();
    s.fake.handlers.checkInScope = (): ScopeCheckDto => ({
      hosts: ["a.example.com", "b.example.com"],
      recent: 1,
      internal: 0,
    });
    await run(s, COMMAND_IDS.scope, BASE);
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
    expect(s.radar.state.ask?.question).toBe(
      scopeQuestion({ hosts: 2, recent: 1, internal: 0 }),
    );
    expect(s.fake.goTo).toEqual([PAGE_PATH]);
    s.radar.answer(true);
    await settle();
    expect(s.fake.argsOf("checkHosts")).toEqual([
      [["a.example.com", "b.example.com"], false],
    ]);
  });

  it("says when there is nothing to send and a failed read sends nothing", async () => {
    const s = await setup();
    s.fake.handlers.checkInScope = (): ScopeCheckDto => ({
      hosts: [],
      recent: 0,
      internal: 0,
    });
    await run(s, COMMAND_IDS.scope, BASE);
    expect(s.radar.state.ask).toBeUndefined();
    expect(s.fake.toasts).toHaveLength(1);
    s.fake.handlers.checkInScope = () =>
      Promise.reject(new Error("no history"));
    await run(s, COMMAND_IDS.scope, BASE);
    expect(s.fake.toasts.at(-1)?.message).toContain("no history");
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
  });
});

const PROJECT_B = "22222222-2222-4222-8222-222222222222";

describe("the scope follows Caido", () => {
  it("scope change reaches the backend", async () => {
    const fake = new FakeSdk();
    fake.scope = { id: "scope-1" };
    await setup([], {}, fake);
    expect(fake.argsOf("setScope")).toEqual([["scope-1"]]);
    fake.changeScope("scope-2");
    await settle();
    fake.changeScope(undefined);
    await settle();
    expect(fake.argsOf("setScope")).toEqual([
      ["scope-1"],
      ["scope-2"],
      [undefined],
    ]);
  });

  it("coming back to the plugin page asks the backend for the state again, once per visit", async () => {
    const s = await setup();
    const asked = (): number => s.fake.argsOf("snapshot").length;
    const start = asked();
    s.fake.changePage("/replay");
    await settle();
    expect(asked()).toBe(start);
    s.fake.changePage(PAGE_PATH);
    await settle();
    expect(asked()).toBe(start + 1);
    // Caido repeats the page it already shows: nothing new.
    s.fake.changePage(PAGE_PATH);
    await settle();
    expect(asked()).toBe(start + 1);
    s.fake.changePage("/replay");
    s.fake.changePage(PAGE_PATH);
    await settle();
    expect(asked()).toBe(start + 2);
  });

  it("the scope of the project that opens is sent again", async () => {
    const fake = new FakeSdk();
    await setup([], {}, fake);
    fake.scope = { id: "scope-9" };
    fake.changeProject("22222222-2222-4222-8222-222222222222");
    await settle();
    expect(fake.argsOf("setScope").at(-1)).toEqual(["scope-9"]);
    // The closing of the old project comes without an id and sends nothing.
    const before = fake.argsOf("setScope").length;
    fake.changeProject(undefined);
    await settle();
    expect(fake.argsOf("setScope")).toHaveLength(before);
  });

  it("with no project open nothing is sent at start or on a scope change, and the project that opens gets the scope once", async () => {
    const fake = new FakeSdk();
    fake.scope = { id: "scope-1" };
    await setup([], { project: project({ projectId: undefined }) }, fake);
    fake.changeScope("scope-2");
    await settle();
    expect(fake.argsOf("setScope")).toEqual([]);
    expect(fake.toasts).toEqual([]);
    fake.handlers.snapshot = () => snapshot();
    fake.changeProject(PROJECT_A);
    await settle();
    expect(fake.argsOf("setScope")).toEqual([["scope-2"]]);
  });

  it("a project switch sends the scope once, whether the page state or Caido's event comes first", async () => {
    const fake = new FakeSdk();
    fake.scope = { id: "scope-1" };
    // The backend shows the project that is open, as the real one does.
    let open = PROJECT_A;
    const s = await setup([], {}, fake);
    fake.handlers.snapshot = () =>
      snapshot({ project: project({ projectId: open }) });
    const before = fake.argsOf("setScope").length;
    // The backend's own report moves the page state to B first; Caido's event follows.
    open = PROJECT_B;
    s.radar.state.project = { ...s.radar.state.project, projectId: PROJECT_B };
    await settle();
    fake.changeProject(PROJECT_B);
    await settle();
    expect(fake.argsOf("setScope")).toHaveLength(before + 1);
    // And the other way round: Caido's event first, the page state after.
    open = PROJECT_A;
    fake.changeProject(PROJECT_A);
    await settle();
    expect(fake.argsOf("setScope")).toHaveLength(before + 2);
  });

  it("after the project closes a scope change sends nothing and shows no toast, and the project that opens again gets the scope", async () => {
    const fake = new FakeSdk();
    fake.scope = { id: "scope-1" };
    await setup([], {}, fake);
    const before = fake.argsOf("setScope").length;
    // The backend knows the project closed: its snapshot shows none.
    fake.handlers.snapshot = () =>
      snapshot({ project: project({ projectId: undefined }) });
    fake.changeProject(undefined);
    fake.changeScope("scope-2");
    await settle();
    expect(fake.argsOf("setScope")).toHaveLength(before);
    expect(fake.toasts).toEqual([]);
    fake.handlers.snapshot = () => snapshot();
    // The same project opening again is sent for, as a new one is.
    fake.changeProject(PROJECT_A);
    await settle();
    expect(fake.argsOf("setScope").at(-1)).toEqual(["scope-2"]);
    expect(fake.argsOf("setScope")).toHaveLength(before + 1);
  });

  it("an id-less project event at start-up, with a project open, does not stop the scope", async () => {
    const fake = new FakeSdk();
    fake.scope = { id: "scope-1" };
    await setup([], {}, fake);
    const before = fake.argsOf("setScope").length;
    // Caido's only word is "closed", but the backend still shows the open project.
    fake.changeProject(undefined);
    fake.changeScope("scope-2");
    await settle();
    expect(fake.argsOf("setScope")).toHaveLength(before + 1);
    expect(fake.argsOf("setScope").at(-1)).toEqual(["scope-2"]);
    fake.changeScope("scope-3");
    await settle();
    expect(fake.argsOf("setScope").at(-1)).toEqual(["scope-3"]);
  });

  it("a project the first snapshot shows gets the scope once, even when it arrives after the start", async () => {
    const fake = new FakeSdk();
    fake.scope = { id: "scope-1" };
    await setup([], {}, fake);
    expect(fake.argsOf("setScope")).toEqual([["scope-1"]]);
  });

  it("a refused setScope is told in a toast, and the plugin never sets Caido's scope", async () => {
    const fake = new FakeSdk();
    fake.handlers.setScope = () => Promise.reject(new Error("no project"));
    await setup([], {}, fake);
    fake.changeScope("scope-2");
    await settle();
    expect(fake.toasts.at(-1)?.message).toContain("no project");
  });

  it("no source file changes Caido's scope or its site map's structure", () => {
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(ts|vue)$/.test(f))
      .map((f) => readFileSync(path.join(SRC, f), "utf8"));
    expect(files.length).toBeGreaterThan(10);
    const text = files.join("\n");
    expect(text).not.toMatch(/\b(createScope|updateScope|deleteScope)\b/);
    expect(text).not.toMatch(/sitemap\.setScope/);
    // The only scope calls are the two that read.
    const used = [...text.matchAll(/\.scopes\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(used)).toEqual(
      new Set(["getCurrentScope", "onCurrentScopeChange"]),
    );
  });

  describe("the note after a project change", () => {
    const PROJECT_B = "22222222-2222-4222-8222-222222222222";

    async function shown(
      fake: FakeSdk,
    ): Promise<{ s: Setup; w: VueWrapper; restore: () => void }> {
      const restore = fakeLayout();
      const s = await setup([row("a.example.com")], {}, fake);
      const w = mount(RadarPage, {
        props: { radar: s.radar },
        attachTo: document.body,
        global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
      });
      await settle();
      return { s, w, restore };
    }
    const noteOf = (w: VueWrapper) => w.find("[data-scope-note]");

    it("is not shown at start, with or without a scope", async () => {
      const fake = new FakeSdk();
      const { w, restore } = await shown(fake);
      expect(noteOf(w).exists()).toBe(false);
      w.unmount();
      restore();
    });

    it("is shown after a project change while the scope is unset, and says a reload may be needed", async () => {
      const fake = new FakeSdk();
      fake.scope = { id: "scope-1" };
      const { s, w, restore } = await shown(fake);
      fake.scope = undefined;
      fake.changeProject(undefined);
      fake.changeProject(PROJECT_B);
      await settle();
      expect(s.radar.state.scopeNote).toBe(true);
      expect(noteOf(w).text()).toBe(SCOPE_RELOAD_NOTE);
      expect(SCOPE_RELOAD_NOTE).not.toContain(String.fromCharCode(0x2014));
      w.unmount();
      restore();
    });

    it("is not shown when the project that opens has a scope", async () => {
      const fake = new FakeSdk();
      const { s, w, restore } = await shown(fake);
      fake.scope = { id: "scope-9" };
      fake.changeProject(PROJECT_B);
      await settle();
      expect(s.radar.state.scopeNote).toBe(false);
      expect(noteOf(w).exists()).toBe(false);
      w.unmount();
      restore();
    });

    it("is hidden as soon as a scope change event arrives", async () => {
      const fake = new FakeSdk();
      const { w, restore } = await shown(fake);
      fake.changeProject(PROJECT_B);
      await settle();
      expect(noteOf(w).exists()).toBe(true);
      fake.changeScope("scope-2");
      await settle();
      expect(noteOf(w).exists()).toBe(false);
      // An event that unsets the scope is an event too: Caido is reporting again.
      fake.scope = undefined;
      fake.changeProject("33333333-3333-4333-8333-333333333333");
      await settle();
      expect(noteOf(w).exists()).toBe(true);
      fake.changeScope(undefined);
      await settle();
      expect(noteOf(w).exists()).toBe(false);
      w.unmount();
      restore();
    });
  });

  it("the table's scope set is the one the backend reports", async () => {
    const s = await setup([row("a.example.com")], {
      project: project({ scopeId: "scope-1" }),
    });
    expect(s.radar.state.project.scopeId).toBe("scope-1");
  });
});

describe("the request view mode, RadarEditorTest", () => {
  const modeOf = (fake: FakeSdk) => {
    const m = fake.viewModes.find((v) => v.where === "httpHistory");
    if (m === undefined) throw new Error("no view mode");
    return m;
  };

  async function show(s: Setup, host: string, where = "httpHistory") {
    const m = s.fake.viewModes.find((v) => v.where === where);
    if (m === undefined) throw new Error("no view mode");
    const w = mount(m.view.component as Component, {
      props: { ...m.view.props, request: requestCtx(host).request },
    });
    await settle();
    return w;
  }

  it("is named Hirdman Radar and is offered only for hosts of the table", async () => {
    const s = await setup([row("a.example.com")]);
    const m = modeOf(s.fake);
    expect(m.label).toBe("Hirdman Radar");
    expect(m.when?.(requestCtx("a.example.com").request)).toBe(true);
    expect(m.when?.(requestCtx("A.Example.com").request)).toBe(true);
    expect(m.when?.(requestCtx("other.example.org").request)).toBe(false);
  });

  it("follows the Replay draft's host when a draft is given, not the saved request's", async () => {
    const s = await setup([row("a.example.com"), row("b.example.com")]);
    const m = modeOf(s.fake);
    mount(m.view.component as Component, {
      props: {
        ...m.view.props,
        request: requestCtx("a.example.com").request,
        draft: { host: "b.example.com" },
      },
    });
    await settle();
    expect(s.fake.argsOf("hostFacts")).toEqual([["b.example.com"]]);
  });

  it("view mode shows nothing for a host not in the table", async () => {
    const s = await setup([row("a.example.com")]);
    const w = await show(s, "other.example.org");
    expect(w.text()).toBe("");
    expect(w.find("button").exists()).toBe(false);
    expect(s.fake.argsOf("hostFacts")).toEqual([["other.example.org"]]);
  });

  it("a hostFacts answer that arrives as null (undefined over the RPC) shows nothing", async () => {
    const s = await setup([row("a.example.com")]);
    s.fake.handlers.hostFacts = () => null as never;
    const w = await show(s, "a.example.com");
    expect(w.text()).toBe("");
    expect(w.find("[data-lines]").exists()).toBe(false);
  });

  it("the tab empties when the row is removed while it is open", async () => {
    const s = await setup([row("a.example.com")]);
    const w = await show(s, "a.example.com");
    expect(w.text()).toContain("a.example.com");
    s.fake.handlers.hostFacts = () => null as never;
    s.fake.emit("radar:rows", {
      projectId: s.radar.state.project.projectId ?? "",
      rows: [],
      removed: ["a.example.com"],
    });
    await settle();
    expect(w.text()).toBe("");
  });

  it("shows the row of the host from hostFacts, as text", async () => {
    const s = await setup([row("a.example.com", 3)]);
    const w = await show(s, "a.example.com");
    expect(s.fake.argsOf("hostFacts")).toEqual([["a.example.com"]]);
    expect(w.text()).toContain("a.example.com");
    expect(w.text()).toContain("Checked 2026-11-29 12:00 UTC");
  });

  it("serverOrProjectTextIsNeverReadAsHtml", async () => {
    const hostile: RowDto = {
      result: hostResult({
        host: "a.example.com",
        domain: "example.com",
        status: "CHECKED",
        stealer: 1,
        checkedAt: NOW,
        findings: [
          {
            kind: "x",
            severity: "high",
            confidence: "tentative",
            name: "<img src=x onerror=alert(1)>",
            detail: undefined,
            background: undefined,
            remediation: undefined,
            review: "<b>bold</b>",
          },
        ],
      }),
      marks: {},
    };
    const s = await setup([hostile]);
    const w = await show(s, "a.example.com");
    expect(w.find("img").exists()).toBe(false);
    expect(w.find("b").exists()).toBe(false);
    expect(w.text()).toContain("<img src=x onerror=alert(1)>");
  });

  it("is added to every part of Caido that has request view modes", async () => {
    const s = await setup([row("a.example.com")]);
    for (const where of ["sitemap", "replay", "automate", "findings"]) {
      expect((await show(s, "a.example.com", where)).text()).toContain(
        "a.example.com",
      );
    }
  });

  it("checkAgainQueuesTheHost and says it is queued", async () => {
    const s = await setup([row("a.example.com")]);
    const w = await show(s, "a.example.com");
    await w.find("[data-check]").trigger("click");
    await settle();
    expect(s.fake.argsOf("checkHosts")).toEqual([[["a.example.com"], true]]);
    expect(w.text()).toContain(VIEW_QUEUED);
  });

  it("aPrivateProjectKeepsTheCheckButtonOffAndSaysWhy", async () => {
    const s = await setup([row("a.example.com")], {
      project: project({ private: true }),
    });
    const w = await show(s, "a.example.com");
    const b = w.find<HTMLButtonElement>("[data-check]");
    expect(b.element.disabled).toBe(true);
    expect(b.attributes("title")).toBe(VIEW_PRIVATE);
    await b.trigger("click");
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
  });

  it("showInThePageDoesWhatTheMenuItemDoes", async () => {
    const s = await setup([row("a.example.com")]);
    const w = await show(s, "a.example.com");
    await w.find("[data-show]").trigger("click");
    expect(s.radar.state.selected).toEqual(["a.example.com"]);
    expect(s.fake.goTo).toEqual([PAGE_PATH]);
  });

  it("follows the row when it changes", async () => {
    const s = await setup([row("a.example.com", 0)]);
    const w = await show(s, "a.example.com");
    s.fake.handlers.hostFacts = () => row("a.example.com", 7);
    s.fake.emit("radar:rows", {
      projectId: s.radar.state.project.projectId ?? "",
      rows: [row("a.example.com", 7)],
      removed: [],
    });
    await settle();
    expect(s.fake.argsOf("hostFacts").length).toBeGreaterThan(1);
    expect(w.text()).toBeTruthy();
  });
});

describe("the site map indicators", () => {
  const risky = (host: string, severity: string): RowDto => ({
    result: hostResult({
      host,
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      checkedAt: NOW,
      findings: [
        {
          kind: "k",
          severity,
          confidence: "tentative",
          name: "Leak",
          detail: undefined,
          background: undefined,
          remediation: undefined,
          review: undefined,
        },
      ],
    }),
    marks: {},
  });

  it("marks existing entries of hosts with high or medium risk only", async () => {
    const fake = new FakeSdk();
    fake.sitemapEntries = [
      { id: "e1", label: "a.example.com" },
      { id: "e2", label: "https://b.example.com:443" },
      { id: "e3", label: "c.example.com" },
      { id: "e4", label: "d.example.com" },
      { id: "e5", label: "unknown.example.org" },
    ];
    await setup(
      [
        risky("a.example.com", "high"),
        risky("b.example.com", "medium"),
        risky("c.example.com", "low"),
        row("d.example.com"),
      ],
      {},
      fake,
    );
    expect([...fake.indicators.keys()].sort()).toEqual(["e1", "e2"]);
    expect(fake.indicators.get("e1")?.description).toBe(siteMapNote("HIGH"));
    expect(fake.indicators.get("e2")?.description).toBe(siteMapNote("MEDIUM"));
  });

  it("marks an entry that appears later and takes the mark off when the risk goes", async () => {
    const fake = new FakeSdk();
    const s = await setup([risky("a.example.com", "high")], {}, fake);
    expect(fake.indicators.size).toBe(0);
    fake.changeSitemap([{ id: "e1", label: "a.example.com" }]);
    await settle();
    expect([...fake.indicators.keys()]).toEqual(["e1"]);
    fake.emit("radar:rows", {
      projectId: s.radar.state.project.projectId ?? "",
      rows: [risky("a.example.com", "low")],
      removed: [],
    });
    await settle();
    expect(fake.indicators.size).toBe(0);
  });
});
