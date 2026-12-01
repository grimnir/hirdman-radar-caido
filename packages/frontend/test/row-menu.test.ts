/* eslint-disable compat/compat -- tests run in Node */
import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import {
  DEFAULT_OPTIONS,
  importantText,
  MAX_NOTE,
  NONE_LEFT,
  PRIVATE_HINT,
  ROW_MENU,
  sendQuestion,
  triage,
} from "core";
import {
  detectLoginPage,
  finding,
  hostResult,
  type HostResultInput,
  type LoginPage,
  type RowView,
} from "core";
import PrimeVue from "primevue/config";
import type { RowDto, Snapshot } from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendHostsToFiles } from "../src/caido/files";
import {
  COLLECTION,
  MAX_SESSIONS,
  type ReplayNotes,
  sendLoginToReplay,
} from "../src/caido/replay";
import ResultsTable from "../src/components/ResultsTable.vue";
import { menuEntries } from "../src/components/row-menu";
import { type Radar, useRadarState } from "../src/state/radar-state";
import {
  NO_PROJECT_HINT,
  REPLAY_TIP,
  replayLine,
  SEND_FILES,
} from "../src/texts";

import {
  FakeSdk,
  project,
  PROJECT_A,
  settle,
  snapshot,
} from "./fakes/fake-sdk";
import { fakeLayout } from "./fakes/layout";

// Ports of the row menu parts of Java RadarTabTest and TriageActionsTest, of BurpRepeaterTest (Replay) and of
// RadarPayloadsTest (Files). What the menu offers is core's ROW_MENU and menuModel; these check what the page draws and
// asks of the backend and of Caido.

const NOW = Date.parse("2026-11-30T12:00:00Z");
const D = "example.com";
const LOGIN: LoginPage = (() => {
  const page = detectLoginPage(
    "/owa/auth/logon.aspx",
    200,
    () => undefined,
    () => false,
  );
  if (page === undefined) throw new Error("no login page for the fixture");
  return page;
})();

let restoreLayout: () => void;
let written: string[];
beforeEach(() => {
  restoreLayout = fakeLayout();
  document.body.style.backgroundColor = "rgb(43, 43, 43)";
  written = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (t: string) => {
        written.push(t);
        return Promise.resolve();
      },
    },
  });
});
afterEach(() => {
  restoreLayout();
  document.body.style.backgroundColor = "";
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function rowOf(
  host: string,
  over: Partial<HostResultInput> = {},
  marks: RowDto["marks"] = {},
): RowDto {
  return {
    result: hostResult({
      host,
      domain: D,
      status: "CHECKED",
      checkedAt: NOW - 3 * 24 * 3_600_000,
      ...over,
    }),
    marks,
  };
}

const found = (host: string, priority?: number): RowDto =>
  rowOf(host, { status: "FOUND", checkedAt: undefined, priority });

interface Setup {
  fake: FakeSdk;
  radar: Radar;
  w: VueWrapper;
}

async function table(
  rows: RowDto[],
  over: Partial<Snapshot> = {},
  handlers: (fake: FakeSdk) => void = () => undefined,
): Promise<Setup> {
  const fake = new FakeSdk();
  fake.handlers.snapshot = () => snapshot({ rows, noticeSeen: true, ...over });
  handlers(fake);
  const radar = useRadarState(fake.sdk, () => NOW);
  await settle();
  radar.state.domain = D;
  const w = mount(ResultsTable, {
    props: {
      radar,
      selection: [],
      "onUpdate:selection": (r: RowView[]) => {
        void w.setProps({ selection: r });
      },
    },
    attachTo: document.body,
    global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
  });
  await settle();
  return { fake, radar, w };
}

/** Selects the hosts as the table would, then right-clicks the first of them. */
async function openMenu(s: Setup, hosts: string[]): Promise<void> {
  const rows = hosts.map((h) => {
    const v = s.radar.state.rows.get(h);
    if (v === undefined) throw new Error(`no row ${h}`);
    return v;
  });
  await s.w.setProps({ selection: rows });
  await settle();
  const tr = s.w
    .findAll("tbody tr[role=row]")
    .find((r) => r.find('[data-col="Host"]').text() === hosts[0]);
  if (tr === undefined) throw new Error("the first host is not drawn");
  await tr.trigger("contextmenu");
  await settle();
}

const item = (w: VueWrapper, id: string) =>
  w.find<HTMLButtonElement>(`[data-item="${id}"]`);

async function pick(s: Setup, id: string): Promise<void> {
  await item(s.w, id).trigger("click");
  await settle();
}

describe("the row menu", () => {
  it("lists the items of core's ROW_MENU in order, with the Files item after Replay", async () => {
    const s = await table([rowOf("a.example.com")]);
    await openMenu(s, ["a.example.com"]);
    const ids = s.w
      .findAll("[data-row-menu] button[role=menuitem]")
      .filter((b) => b.attributes("data-item") !== undefined)
      .map((b) => b.attributes("data-item"));
    const core = ROW_MENU.map((i) => i.id);
    const at = core.indexOf("send-login-to-replay") + 1;
    expect(ids).toEqual([
      ...core.slice(0, at),
      "send-hosts-to-files",
      ...core.slice(at),
    ]);
    // Burp's scope and site map items are left out, as the plugin never changes Caido's scope.
    expect(ids).not.toContain("add-to-scope");
    expect(ids).not.toContain("add-to-site-map");
    expect(item(s.w, "send-hosts-to-files").text()).toBe(SEND_FILES);
    expect(s.w.findAll("[data-row-menu] hr").length).toBe(4);
  });

  it("a right click on an unselected row acts on that row alone", async () => {
    const s = await table([rowOf("a.example.com"), rowOf("b.example.com")]);
    await openMenu(s, ["a.example.com"]);
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await settle();
    const b = s.w
      .findAll("tbody tr[role=row]")
      .find((r) => r.find('[data-col="Host"]').text() === "b.example.com");
    await b?.trigger("contextmenu");
    await settle();
    await pick(s, "copy-hosts");
    expect(s.fake.argsOf("copyText")).toEqual([["hosts", ["b.example.com"]]]);
  });

  it("enables items for what the selection holds, as prepareRowMenu does", () => {
    const limits = {
      maxHosts: 2,
      hostsPerHour: 100,
      hostsLeft: 2,
      hostsPerSec: 1,
    };
    const view = (r: RowDto): RowView =>
      ({ host: r.result.host, result: r.result }) as RowView;
    const selected = [
      found("a.example.com", 3),
      found("b.example.com", 1),
      found("c.example.com", 0),
    ].map(view);
    const entries = (o: Partial<Parameters<typeof menuEntries>[0]> = {}) =>
      menuEntries({
        selected,
        failed: [],
        private: false,
        limits,
        ...o,
      });
    const by = (id: string, o?: Parameters<typeof entries>[0]) =>
      entries(o).find((e) => e.id === id);
    // The hour allows 2 of the 3 hosts not checked yet: the item names 2.
    expect(by("check-top")).toMatchObject({
      label: importantText(2),
      enabled: true,
    });
    // All of them would go anyway: no item.
    expect(by("check-top", { limits: undefined })?.enabled).toBe(false);
    expect(by("check-top", { limits: undefined })?.label).toBe(
      importantText(0),
    );
    expect(by("recheck-failed")?.enabled).toBe(false);
    expect(by("recheck-failed", { failed: ["x.example.com"] })?.enabled).toBe(
      true,
    );
    expect(by("send-login-to-replay")).toMatchObject({
      enabled: false,
      tip: REPLAY_TIP,
    });
    expect(by("triage")?.label).toBe("Triage status of 3 hosts...");
    expect(entries({ selected: [] }).every((e) => !e.enabled)).toBe(true);
  });

  it("no project turns the items that send off with that reason", () => {
    const sel = [
      {
        host: "a.example.com",
        result: hostResult({
          host: "a.example.com",
          domain: D,
          status: "CHECKED",
        }),
      },
    ] as unknown as RowView[];
    const e = menuEntries({
      selected: sel,
      failed: ["f.example.com"],
      private: false,
      noProject: true,
      limits: undefined,
    });
    for (const id of ["check", "check-top", "check-again", "recheck-failed"]) {
      const x = e.find((y) => y.id === id);
      expect([x?.enabled, x?.tip], id).toEqual([false, NO_PROJECT_HINT]);
    }
    expect(e.find((y) => y.id === "triage")?.enabled).toBe(true);
  });

  it("Private turns the items that send off, with the reason, and keeps the others", () => {
    const sel = [
      {
        host: "a.example.com",
        result: hostResult({
          host: "a.example.com",
          domain: D,
          status: "CHECKED",
          login: LOGIN,
        }),
      },
    ] as unknown as RowView[];
    const e = menuEntries({
      selected: sel,
      failed: ["f.example.com"],
      private: true,
      limits: undefined,
    });
    const state = Object.fromEntries(
      e.map((x) => [x.id, [x.enabled, x.tip] as const]),
    );
    for (const id of ["check", "check-top", "check-again", "recheck-failed"]) {
      expect(state[id], id).toEqual([false, PRIVATE_HINT]);
    }
    // Nothing leaves Caido with these, so a Private project may use them.
    for (const id of [
      "send-login-to-replay",
      "send-hosts-to-files",
      "create-findings",
      "copy-hosts",
      "copy-csv",
      "copy-report",
      "copy-urls",
      "triage",
      "triage-status",
      "remove",
    ]) {
      expect(state[id]?.[0], id).toBe(true);
    }
  });

  it("asks before checking more than 50 hosts", async () => {
    const hosts = Array.from({ length: 51 }, (_, i) => `h${i}.example.com`);
    const s = await table(hosts.map((h) => rowOf(h)));
    await openMenu(s, hosts);
    await pick(s, "check");
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
    expect(s.w.find("[data-confirm-text]").text()).toBe(sendQuestion(51));
    // Cancel is the default: a stray Enter sends nothing.
    expect(document.activeElement?.getAttribute("data-cancel")).toBe("");
    await s.w.find("[data-cancel]").trigger("click");
    await settle();
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
    expect(s.w.find("[data-confirm]").exists()).toBe(false);

    await openMenu(s, hosts);
    await pick(s, "check");
    await s.w.find("[data-send]").trigger("click");
    await settle();
    expect(s.fake.argsOf("checkHosts")).toEqual([[hosts, false]]);
  });

  it("counts only the hosts a check would send when it decides to ask", async () => {
    // 52 hosts, two of them checked an hour ago: 50 are sent, which is no question.
    const hosts = Array.from({ length: 52 }, (_, i) => `h${i}.example.com`);
    const s = await table(
      hosts.map((h, i) =>
        rowOf(h, i < 2 ? { checkedAt: NOW - 3_600_000 } : {}),
      ),
    );
    await openMenu(s, hosts);
    await pick(s, "check");
    expect(s.w.find("[data-confirm]").exists()).toBe(false);
    expect(s.fake.argsOf("checkHosts")).toEqual([[hosts, false]]);
    // Check again sends all of them, so it asks.
    await openMenu(s, hosts);
    await pick(s, "check-again");
    expect(s.w.find("[data-confirm-text]").text()).toBe(sendQuestion(52));
  });

  it("counts the hosts a check would send by the page's clock, not the system clock", async () => {
    // The system clock is two weeks ahead of the page's: the counts must not change.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW + 14 * 24 * 3_600_000);
    try {
      const hosts = Array.from({ length: 52 }, (_, i) => `h${i}.example.com`);
      const s = await table(
        hosts.map((h, i) =>
          rowOf(h, i < 2 ? { checkedAt: NOW - 3_600_000 } : {}),
        ),
      );
      await openMenu(s, hosts);
      await pick(s, "check");
      expect(s.w.find("[data-confirm]").exists()).toBe(false);
      expect(s.fake.argsOf("checkHosts")).toEqual([[hosts, false]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Check again sends the hosts with the again flag, Re-check failed the failed ones of the domain", async () => {
    const s = await table([
      rowOf("a.example.com"),
      rowOf("b.example.com", { status: "NOT_CHECKED", checkedAt: undefined }),
      rowOf("c.example.com", { status: "NOT_CHECKED", checkedAt: undefined }),
    ]);
    await openMenu(s, ["a.example.com"]);
    await pick(s, "check-again");
    expect(s.fake.argsOf("checkHosts")).toEqual([[["a.example.com"], true]]);
    // The failed hosts of the domain, whatever is selected.
    await openMenu(s, ["a.example.com"]);
    expect(item(s.w, "recheck-failed").element.disabled).toBe(false);
    await pick(s, "recheck-failed");
    expect(s.fake.argsOf("checkHosts")[1]).toEqual([
      ["b.example.com", "c.example.com"],
      false,
    ]);
  });

  it("Check the most important asks the limits afresh and sends the first hosts of the selection", async () => {
    const hosts = ["a.example.com", "b.example.com", "c.example.com"];
    const s = await table(
      [
        found(hosts[0] ?? "", 0),
        found(hosts[1] ?? "", 3),
        found(hosts[2] ?? "", 1),
      ],
      {
        meta: {
          line: { text: "", tryAgain: false, links: [] },
          footer: "",
          meta: {
            limits: { maxHosts: 2, hostsPerHour: 100, hostsLeft: 2 },
          } as never,
        },
      },
    );
    await openMenu(s, hosts);
    expect(item(s.w, "check-top").text()).toBe(importantText(2));
    // The hour has since used more: the server answers with fewer hosts left.
    s.fake.handlers.checkServer = () => {
      s.fake.emit("radar:meta", {
        line: { text: "", tryAgain: false, links: [] },
        footer: "",
        meta: {
          limits: { maxHosts: 2, hostsPerHour: 100, hostsLeft: 1 },
        } as never,
      });
    };
    await pick(s, "check-top");
    expect(s.fake.argsOf("checkServer")).toHaveLength(1);
    // The most important first: priority 3, then 1; only one is left this hour.
    expect(s.fake.argsOf("checkHosts")).toEqual([[["b.example.com"], false]]);
  });

  it("Check the most important says so when this hour is used up, and sends nothing", async () => {
    const hosts = ["a.example.com", "b.example.com", "c.example.com"];
    const s = await table(
      hosts.map((h) => found(h, 1)),
      {
        meta: {
          line: { text: "", tryAgain: false, links: [] },
          footer: "",
          meta: {
            limits: { maxHosts: 2, hostsPerHour: 100, hostsLeft: 2 },
          } as never,
        },
      },
    );
    s.fake.handlers.checkServer = () => {
      s.fake.emit("radar:meta", {
        line: { text: "", tryAgain: false, links: [] },
        footer: "",
        meta: {
          limits: { maxHosts: 2, hostsPerHour: 100, hostsLeft: 0 },
        } as never,
      });
    };
    await openMenu(s, hosts);
    await pick(s, "check-top");
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
    expect(s.fake.toasts.map((t) => t.message)).toEqual([NONE_LEFT]);
  });
});

describe("the question before a send", () => {
  const MANY = Array.from({ length: 80 }, (_, i) => found(`h${i}.example.com`));
  const root = rowOf("example.com", { stealer: 2, findings: [] });
  const withLimits = (left: number): Partial<Snapshot> => ({
    meta: {
      line: { text: "", tryAgain: false, links: [] },
      footer: "",
      meta: {
        limits: { maxHosts: 100, hostsPerHour: 100, hostsLeft: left },
      } as never,
    },
  });

  it("Check them reads this hour's allowance afresh before it asks", async () => {
    const s = await table([root, ...MANY], withLimits(100), (fake) => {
      fake.handlers.checkServer = () => {
        fake.emit("radar:meta", {
          line: { text: "", tryAgain: false, links: [] },
          footer: "",
          meta: {
            limits: { maxHosts: 100, hostsPerHour: 100, hostsLeft: 10 },
          } as never,
        });
      };
    });
    await s.w.find("[data-check-rest]").trigger("click");
    await settle();
    expect(s.fake.argsOf("checkServer")).toHaveLength(1);
    expect(s.w.find("[data-confirm-text]").text()).toContain(
      "Your address can check 10 more hosts this hour",
    );
  });

  it("closes when Private is ticked while it is shown", async () => {
    const s = await table([root, ...MANY], withLimits(100));
    await s.w.find("[data-check-rest]").trigger("click");
    await settle();
    expect(s.w.find("[data-confirm]").exists()).toBe(true);
    await s.radar.setPrivate(true);
    await settle();
    expect(s.w.find("[data-confirm]").exists()).toBe(false);
    expect(s.fake.argsOf("checkHosts")).toEqual([]);
  });

  it("closes when the project turns Private from elsewhere", async () => {
    const s = await table([root, ...MANY], withLimits(100));
    await s.w.find("[data-check-rest]").trigger("click");
    await settle();
    expect(s.radar.state.ask).toBeDefined();
    s.fake.emit("radar:project", project({ private: true }));
    await settle();
    expect(s.radar.state.ask).toBeUndefined();
  });

  it("the done line's Check the most important link asks the limits afresh too", async () => {
    const s = await table(
      [root, ...MANY],
      {
        ...withLimits(100),
        jobs: {
          jobs: [
            {
              id: 1,
              kind: "FIND_AND_CHECK",
              name: "Find and check: example.com",
              state: "DONE",
              status: "Done",
              automatic: false,
              domain: D,
              silentSources: 0,
            },
          ],
          otherProjectJobs: 0,
        },
      },
      (fake) => {
        fake.handlers.checkServer = () => {
          fake.emit("radar:meta", {
            line: { text: "", tryAgain: false, links: [] },
            footer: "",
            meta: {
              limits: { maxHosts: 100, hostsPerHour: 100, hostsLeft: 5 },
            } as never,
          });
        };
      },
    );
    await s.w.find('[data-action="check-top"]').trigger("click");
    await settle();
    // The last /meta said 80; the server says 5 are left, which needs no question.
    expect(s.fake.argsOf("checkServer")).toHaveLength(1);
    expect(s.w.find("[data-confirm]").exists()).toBe(false);
    expect(s.fake.argsOf("checkTop")).toEqual([[5, D]]);
  });

  it("Check the most important of the rest line says so when the hour is used up", async () => {
    const s = await table([root, ...MANY], withLimits(20), (fake) => {
      fake.handlers.checkServer = () => {
        fake.emit("radar:meta", {
          line: { text: "", tryAgain: false, links: [] },
          footer: "",
          meta: {
            limits: { maxHosts: 100, hostsPerHour: 100, hostsLeft: 0 },
          } as never,
        });
      };
    });
    await s.w.find("[data-check-important]").trigger("click");
    await settle();
    expect(s.fake.argsOf("checkTop")).toEqual([]);
    expect(s.fake.toasts.map((t) => t.message)).toEqual([NONE_LEFT]);
  });
});

describe("Copy and Remove", () => {
  it("Copy as URLs gives https:// URLs one per line", async () => {
    const hosts = ["a.example.com", "b.example.com"];
    const s = await table(
      hosts.map((h) => rowOf(h)),
      {},
      (fake) => {
        fake.handlers.copyText = (kind, h) =>
          kind === "urls" ? h.map((x) => `https://${x}/`).join("\n") : "";
      },
    );
    await openMenu(s, hosts);
    await pick(s, "copy-urls");
    expect(s.fake.argsOf("copyText")).toEqual([["urls", hosts]]);
    expect(written).toEqual(["https://a.example.com/\nhttps://b.example.com/"]);
  });

  it("Copy hosts, Copy as CSV and Copy for report copy what the backend gives", async () => {
    const s = await table([rowOf("a.example.com")], {}, (fake) => {
      fake.handlers.copyText = (kind) => `text of ${kind}`;
    });
    for (const [id, kind] of [
      ["copy-hosts", "hosts"],
      ["copy-csv", "csv"],
      ["copy-report", "report"],
    ] as const) {
      await openMenu(s, ["a.example.com"]);
      await pick(s, id);
      expect(written.at(-1)).toBe(`text of ${kind}`);
    }
    // The menu closes after a choice.
    expect(s.w.find("[data-row-menu]").exists()).toBe(false);
  });

  it("Ctrl+C on the table copies the host names, Delete removes the host", async () => {
    const s = await table([rowOf("a.example.com")], {}, (fake) => {
      fake.handlers.copyText = () => "a.example.com";
    });
    await s.w.setProps({
      selection: [s.radar.state.rows.get("a.example.com")],
    });
    await settle();
    const box = s.w.find("[data-table]");
    await box.trigger("keydown", { key: "c", ctrlKey: true, metaKey: false });
    await box.trigger("keydown", { key: "c", metaKey: true });
    await settle();
    expect(s.fake.argsOf("copyText")).toHaveLength(1);
    await box.trigger("keydown", { key: "Delete" });
    await settle();
    expect(s.fake.argsOf("remove")).toEqual([[["a.example.com"], PROJECT_A]]);
  });

  it("Remove asks first for more than one host, with Cancel as the default", async () => {
    const hosts = ["a.example.com", "b.example.com"];
    const s = await table(hosts.map((h) => rowOf(h)));
    await openMenu(s, hosts);
    await pick(s, "remove");
    expect(s.fake.argsOf("remove")).toEqual([]);
    expect(s.w.find("[data-confirm-text]").text()).toBe(
      "Remove 2 hosts from the results?",
    );
    expect(s.w.find("[data-send]").text()).toBe("Remove");
    await s.w.find("[data-cancel]").trigger("click");
    await settle();
    expect(s.fake.argsOf("remove")).toEqual([]);
    await openMenu(s, hosts);
    await pick(s, "remove");
    await s.w.find("[data-send]").trigger("click");
    await settle();
    expect(s.fake.argsOf("remove")).toEqual([[hosts, PROJECT_A]]);
  });

  it("Remove takes one host without asking", async () => {
    const s = await table([rowOf("a.example.com")]);
    await openMenu(s, ["a.example.com"]);
    await pick(s, "remove");
    expect(s.fake.argsOf("remove")).toEqual([[["a.example.com"], PROJECT_A]]);
  });
});

describe("Create findings", () => {
  it("creates findings for the selected hosts and tells how many, naming hosts left out by scope", async () => {
    const leak = rowOf(
      "a.example.com",
      {
        stealer: 2,
        findings: [
          finding({
            kind: "stealer_logs",
            severity: "high",
            confidence: "tentative",
            name: "n",
            detail: "",
            background: "",
            remediation: "",
            review: undefined,
          }),
        ],
      },
      { inScope: false },
    );
    const s = await table(
      [leak],
      {
        project: project({ scopeId: "scope" }),
        options: { ...DEFAULT_OPTIONS, includeOutOfScope: false },
      },
      (fake) => {
        fake.handlers.createFindings = () => 0;
      },
    );
    await openMenu(s, ["a.example.com"]);
    await pick(s, "create-findings");
    expect(s.fake.argsOf("createFindings")).toEqual([[["a.example.com"]]]);
    const message = s.fake.toasts[0]?.message ?? "";
    expect(message).toContain(
      "created 0 findings for 1 host. 1 host with leaks is out of Caido's scope",
    );
  });

  it("works in a Private project", async () => {
    const s = await table(
      [rowOf("a.example.com")],
      {
        project: project({ private: true }),
      },
      (fake) => {
        fake.handlers.createFindings = () => 2;
      },
    );
    await openMenu(s, ["a.example.com"]);
    expect(item(s.w, "create-findings").element.disabled).toBe(false);
    await pick(s, "create-findings");
    expect(s.fake.toasts[0]?.message).toBe(
      "Hirdman Radar: created 2 findings for 1 host",
    );
  });
});

describe("triage", () => {
  const rows = [
    rowOf("a.example.com", {
      triage: triage("IN_PROGRESS", "look at the OWA login"),
    }),
    rowOf("b.example.com", { triage: triage("DONE", "other note") }),
  ];

  it("triage dialog saves status and note", async () => {
    const s = await table(rows);
    await openMenu(s, ["a.example.com"]);
    await pick(s, "triage");
    expect(s.w.find("[data-triage-dialog]").text()).toContain("Triage");
    // The dialog starts from the host's triage.
    expect(
      s.w.find<HTMLSelectElement>("[data-triage-status]").element.value,
    ).toBe("IN_PROGRESS");
    expect(
      s.w.find<HTMLTextAreaElement>("[data-triage-note]").element.value,
    ).toBe("look at the OWA login");
    await s.w.find("[data-triage-status]").setValue("REPORTED");
    await s.w.find("[data-triage-note]").setValue("reported to the owner");
    expect(s.w.find("[data-triage-counter]").text()).toBe(`21 of ${MAX_NOTE}`);
    await s.w.find("[data-triage-ok]").trigger("click");
    await settle();
    expect(s.fake.argsOf("triage")).toEqual([
      [["a.example.com"], "REPORTED", "reported to the owner", PROJECT_A],
    ]);
    expect(s.w.find("[data-triage-dialog]").exists()).toBe(false);
  });

  it("f2OpensTheDialogForTheSelectedRows", async () => {
    const s = await table(rows);
    await s.w.setProps({
      selection: ["a.example.com", "b.example.com"].map((h) =>
        s.radar.state.rows.get(h)!,
      ),
    });
    await settle();
    await s.w.find("[data-table]").trigger("keydown", { key: "F2" });
    await settle();
    expect(s.w.find("[data-triage-dialog]").exists()).toBe(true);
    expect(s.radar.state.triage?.hosts).toEqual([
      "a.example.com",
      "b.example.com",
    ]);
  });

  it("f2DoesNothingWithoutASelectionOrWhileTheDialogIsOpen", async () => {
    const s = await table(rows);
    await s.w.find("[data-table]").trigger("keydown", { key: "F2" });
    await settle();
    expect(s.w.find("[data-triage-dialog]").exists()).toBe(false);
    await s.w.setProps({
      selection: [s.radar.state.rows.get("a.example.com")!],
    });
    await settle();
    s.radar.askTriage(["b.example.com"], triage("DONE", "other note"));
    await s.w.find("[data-table]").trigger("keydown", { key: "F2" });
    await settle();
    expect(s.radar.state.triage?.hosts).toEqual(["b.example.com"]);
  });

  it("Cancel and Escape change nothing", async () => {
    const s = await table(rows);
    await openMenu(s, ["a.example.com"]);
    await pick(s, "triage");
    await s.w.find("[data-triage-status]").setValue("DONE");
    await s.w.find("[data-triage-cancel]").trigger("click");
    expect(s.w.find("[data-triage-dialog]").exists()).toBe(false);
    await openMenu(s, ["a.example.com"]);
    await pick(s, "triage");
    await s.w
      .find("[data-triage-dialog] [role=dialog]")
      .trigger("keydown", { key: "Escape" });
    expect(s.w.find("[data-triage-dialog]").exists()).toBe(false);
    expect(s.fake.argsOf("triage")).toEqual([]);
  });

  it("the note is cut at the limit", async () => {
    const s = await table(rows);
    await openMenu(s, ["a.example.com"]);
    await pick(s, "triage");
    await s.w.find("[data-triage-note]").setValue("x".repeat(MAX_NOTE + 40));
    expect(s.w.find("[data-triage-counter]").text()).toBe(
      `${MAX_NOTE} of ${MAX_NOTE}`,
    );
    await s.w.find("[data-triage-ok]").trigger("click");
    await settle();
    expect(s.fake.argsOf("triage")[0]?.[2]).toBe("x".repeat(MAX_NOTE));
  });

  it("several hosts get a status and keep their own notes", async () => {
    const s = await table(rows);
    await openMenu(s, ["a.example.com", "b.example.com"]);
    expect(item(s.w, "triage").text()).toBe("Triage status of 2 hosts...");
    await pick(s, "triage");
    expect(
      s.w.find<HTMLTextAreaElement>("[data-triage-note]").element.disabled,
    ).toBe(true);
    expect(s.w.find("[data-triage-dialog]").text()).toContain(
      "Each host keeps its own note.",
    );
    await s.w.find("[data-triage-status]").setValue("IGNORED");
    await s.w.find("[data-triage-ok]").trigger("click");
    await settle();
    // No note is sent: the backend keeps each host's own.
    expect(s.fake.argsOf("triage")).toEqual([
      [["a.example.com", "b.example.com"], "IGNORED", undefined, PROJECT_A],
    ]);
  });

  it("Set triage status sets one status on every selected host", async () => {
    const s = await table(rows);
    await openMenu(s, ["a.example.com", "b.example.com"]);
    await pick(s, "triage-status");
    expect(s.w.findAll("[data-status]").map((b) => b.text())).toEqual([
      "New",
      "In progress",
      "Done",
      "Ignored",
      "Reported",
    ]);
    await s.w.find('[data-status="REPORTED"]').trigger("click");
    await settle();
    expect(s.fake.argsOf("triage")).toEqual([
      [["a.example.com", "b.example.com"], "REPORTED", undefined, PROJECT_A],
    ]);
  });

  it("a note with markup shows as text", async () => {
    const evil = '<img src=x onerror="alert(1)">';
    const s = await table([
      rowOf("a.example.com", { triage: triage("NEW", evil) }),
    ]);
    await openMenu(s, ["a.example.com"]);
    await pick(s, "triage");
    expect(
      s.w.find<HTMLTextAreaElement>("[data-triage-note]").element.value,
    ).toBe(evil);
    expect(s.w.find("[data-triage-dialog] img").exists()).toBe(false);
  });
});

describe("Replay", () => {
  const stored = (host: string, port = "") =>
    `GET /owa/auth/logon.aspx HTTP/1.1\r\nHost: ${host}${port}\r\n\r\n`;

  /** An SDK whose backend has a login page for each host; `exchanges` holds the hosts Caido stored a request for. */
  function replayFake(hosts: string[], exchanges: string[]): FakeSdk {
    const fake = new FakeSdk();
    fake.handlers.loginExchange = (h) =>
      exchanges.includes(h) ? { page: LOGIN, request: stored(h) } : undefined;
    fake.handlers.hostFacts = (h) =>
      hosts.includes(h) ? rowOf(h, { login: LOGIN }) : undefined;
    return fake;
  }

  it("Replay gets at most 10 sessions named 'Radar: <host>' and nothing is sent", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const hosts = Array.from(
      { length: MAX_SESSIONS + 4 },
      (_, i) => `h${i}.example.com`,
    );
    const fake = replayFake(hosts, hosts);
    const notes: ReplayNotes = { built: [], cut: 0 };
    const n = await sendLoginToReplay(fake.sdk, hosts, notes);
    expect(n).toBe(10);
    expect(fake.replay.sessions.map((s) => s.name)).toEqual(
      hosts.slice(0, 10).map((h) => `Radar: ${h}`),
    );
    // One collection, made once, named for the plugin.
    expect(fake.replay.collections.map((c) => c.name)).toEqual([COLLECTION]);
    expect(COLLECTION).toBe("Hirdman Radar");
    expect(new Set(fake.replay.sessions.map((s) => s.collectionId))).toEqual(
      new Set([fake.replay.collections[0]?.id]),
    );
    expect(notes.cut).toBe(4);
    expect(replayLine(n, notes.cut, notes.built)).toBe(
      "Hirdman Radar: opened 10 login pages in Replay, nothing was sent. 4 more were not opened, send fewer at a time",
    );
    // A session is only created: no request goes out, from Replay or from the page.
    expect(fake.replay.sent).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("two quick sends make one collection, even when Caido is slow to create it", async () => {
    const fake = replayFake(["a.example.com", "b.example.com"], []);
    const sdk = fake.sdk;
    let made = 0;
    // Caido lists the collection only once it is made, a moment after the call.
    (
      sdk.replay as {
        createCollection: (name: string) => Promise<{ id: string }>;
      }
    ).createCollection = async (name: string) => {
      made++;
      await new Promise((r) => setTimeout(r, 5));
      const c = { id: `c${made}`, name };
      fake.replay.collections.push(c);
      return c;
    };
    await Promise.all([
      sendLoginToReplay(sdk, ["a.example.com"]),
      sendLoginToReplay(sdk, ["b.example.com"]),
    ]);
    expect(made).toBe(1);
    expect(fake.replay.sessions).toHaveLength(2);
    expect(new Set(fake.replay.sessions.map((s) => s.collectionId)).size).toBe(
      1,
    );
  });

  it("a loginExchange answer that arrives as null falls back to the row's login path", async () => {
    const fake = new FakeSdk();
    fake.handlers.loginExchange = () => null as never;
    fake.handlers.hostFacts = (h) => rowOf(h, { login: LOGIN });
    expect(await sendLoginToReplay(fake.sdk, ["a.example.com"])).toBe(1);
    expect(fake.replay.sessions).toHaveLength(1);
  });

  it("puts the stored request into the session, with the connection of its Host header", async () => {
    const fake = new FakeSdk();
    fake.handlers.loginExchange = (h) => ({
      page: LOGIN,
      request: stored(h, h === "b.example.com" ? ":8080" : ""),
    });
    await sendLoginToReplay(fake.sdk, ["a.example.com", "b.example.com"]);
    expect(fake.replay.sessions.map((s) => s.source)).toEqual([
      {
        type: "Raw",
        raw: stored("a.example.com"),
        connectionInfo: { host: "a.example.com", port: 443, isTLS: true },
      },
      {
        type: "Raw",
        raw: stored("b.example.com", ":8080"),
        connectionInfo: { host: "b.example.com", port: 8080, isTLS: true },
      },
    ]);
    // The plain HTTP port is the one without TLS.
    const plain = new FakeSdk();
    plain.handlers.loginExchange = (h) => ({
      page: LOGIN,
      request: stored(h, ":80"),
    });
    await sendLoginToReplay(plain.sdk, ["c.example.com"]);
    expect(plain.replay.sessions[0]?.source).toMatchObject({
      connectionInfo: { port: 80, isTLS: false },
    });
  });

  it("without a stored request the session holds a raw GET on the login path, and nothing is sent", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const fake = replayFake(["app.example.com"], []);
    const notes: ReplayNotes = { built: [], cut: 0 };
    const n = await sendLoginToReplay(fake.sdk, ["app.example.com"], notes);
    expect(n).toBe(1);
    expect(fake.replay.sessions[0]).toMatchObject({
      name: "Radar: app.example.com",
      source: {
        type: "Raw",
        raw: `GET ${LOGIN.path} HTTP/1.1\r\nHost: app.example.com\r\n\r\n`,
        connectionInfo: { host: "app.example.com", port: 443, isTLS: true },
      },
    });
    expect(notes.built).toEqual([`app.example.com${LOGIN.path}`]);
    expect(replayLine(n, notes.cut, notes.built)).toBe(
      "Hirdman Radar: opened 1 login page in Replay, nothing was sent. Caido had no stored request for " +
        `app.example.com${LOGIN.path}, so Replay has a new one`,
    );
    expect(fake.replay.sent).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("leaves out hosts without a login page, and repeats of a host", async () => {
    const fake = replayFake(
      ["a.example.com", "b.example.com"],
      ["a.example.com"],
    );
    const n = await sendLoginToReplay(fake.sdk, [
      "a.example.com",
      "none.example.com",
      "a.example.com",
      "b.example.com",
    ]);
    expect(n).toBe(2);
    expect(fake.replay.sessions.map((s) => s.name)).toEqual([
      "Radar: a.example.com",
      "Radar: b.example.com",
    ]);
    expect(replayLine(0, 0, [])).toBe(
      "Hirdman Radar: none of the selected hosts has a login page",
    );
    expect(await sendLoginToReplay(fake.sdk, ["none.example.com"])).toBe(0);
    // No session and no collection are made for nothing.
    expect(fake.replay.sessions).toHaveLength(2);
  });

  it("reuses the collection that is there", async () => {
    const fake = replayFake(["a.example.com"], ["a.example.com"]);
    fake.replay.collections.push({ id: "mine", name: COLLECTION });
    await sendLoginToReplay(fake.sdk, ["a.example.com"]);
    expect(fake.replay.collections).toHaveLength(1);
    expect(fake.replay.sessions[0]?.collectionId).toBe("mine");
  });

  it("the menu item sends the login pages to Replay in a Private project, and sends nothing", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const login = rowOf("mail.example.com", { login: LOGIN });
    const s = await table(
      [login, rowOf("plain.example.com")],
      { project: project({ private: true }) },
      (fake) => {
        fake.handlers.loginExchange = (h) => ({
          page: LOGIN,
          request: stored(h),
        });
      },
    );
    await openMenu(s, ["mail.example.com", "plain.example.com"]);
    const b = item(s.w, "send-login-to-replay");
    expect(b.element.disabled).toBe(false);
    expect(b.attributes("title")).toBe(REPLAY_TIP);
    await pick(s, "send-login-to-replay");
    expect(s.fake.replay.sessions.map((x) => x.name)).toEqual([
      "Radar: mail.example.com",
    ]);
    expect(s.fake.replay.sent).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
    expect(s.fake.calls.map((c) => c.method)).not.toContain("checkHosts");
    expect(s.fake.toasts[0]?.message).toBe(
      "Hirdman Radar: opened 1 login page in Replay, nothing was sent",
    );
  });

  it("the item is off while none of the selected hosts has a login page", async () => {
    const s = await table([rowOf("plain.example.com")]);
    await openMenu(s, ["plain.example.com"]);
    expect(item(s.w, "send-login-to-replay").element.disabled).toBe(true);
  });
});

describe("Files", () => {
  it("writes one host per line into hirdman-radar-hosts-<domain>.txt", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const fake = new FakeSdk();
    await sendHostsToFiles(fake.sdk, ["a.example.com", "b.example.com"], D);
    expect(fake.files.map((f) => f.name)).toEqual([
      "hirdman-radar-hosts-example.com.txt",
    ]);
    expect(await fake.files[0]?.text()).toBe("a.example.com\nb.example.com");
    expect(fetched).not.toHaveBeenCalled();
    expect(fake.replay.sent).toEqual([]);
  });

  it("names the file after the registrable domain of the hosts when no domain is given", async () => {
    const fake = new FakeSdk();
    await sendHostsToFiles(fake.sdk, ["a.b.example.org"]);
    expect(fake.files[0]?.name).toBe("hirdman-radar-hosts-example.org.txt");
  });

  it("the menu item saves the selected hosts, in a Private project too", async () => {
    const hosts = ["a.example.com", "b.example.com"];
    const s = await table(
      hosts.map((h) => rowOf(h)),
      {
        project: project({ private: true }),
      },
    );
    await openMenu(s, hosts);
    expect(item(s.w, "send-hosts-to-files").element.disabled).toBe(false);
    await pick(s, "send-hosts-to-files");
    expect(s.fake.files.map((f) => f.name)).toEqual([
      "hirdman-radar-hosts-example.com.txt",
    ]);
    expect(await s.fake.files[0]?.text()).toBe(hosts.join("\n"));
    expect(s.fake.toasts[0]?.message).toBe(
      "Hirdman Radar: saved 2 hosts in Files as hirdman-radar-hosts-example.com.txt",
    );
    expect(s.fake.calls.map((c) => c.method)).not.toContain("checkHosts");
  });

  it("a failed save is told", async () => {
    const hosts = ["a.example.com"];
    const s = await table(hosts.map((h) => rowOf(h)));
    s.fake.files.push = () => {
      throw new Error("disk");
    };
    await openMenu(s, hosts);
    await pick(s, "send-hosts-to-files");
    expect(s.fake.toasts[0]?.message).toContain("could not be saved in Files");
  });
});
