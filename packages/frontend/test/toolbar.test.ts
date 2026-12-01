import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import {
  ALL_DOMAINS,
  DOMAIN_HISTORY_EMPTY,
  domainCard,
  hostResult,
  type HostResultInput,
  NOT_A_DOMAIN,
  pendingText,
  PRIVATE_HINT,
} from "core";
import PrimeVue from "primevue/config";
import type { DomainDto, JobDto, ProjectDto, RowDto, Snapshot } from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Component } from "vue";

import JobsStrip from "../src/components/JobsStrip.vue";
import Toolbar from "../src/components/Toolbar.vue";
import { type Radar, useRadarState } from "../src/state/radar-state";
import {
  CHECK_TIP,
  isHost,
  NO_PROJECT_HINT,
  otherProjectJobs,
  scopeNothing,
  scopeQuestion,
  staleLabel,
} from "../src/texts";
import RadarPage from "../src/views/RadarPage.vue";

import { FakeSdk, project, settle, snapshot } from "./fakes/fake-sdk";
import { fakeLayout } from "./fakes/layout";

// Ports of the toolbar and Jobs strip parts of Java RadarTabTest and JobsPanelTest. What the typed text means is core's
// domainAsk; these check what the page asks of the backend and what it shows.

const NONE: ProjectDto = {
  private: false,
  loadFailed: false,
  savingFails: false,
  privateSaveFailed: false,
  switchLoadFailed: false,
};
const NOW = Date.parse("2026-11-30T12:00:00Z");
const D = "example.com";

let restoreLayout: () => void;
beforeEach(() => {
  restoreLayout = fakeLayout();
  document.body.style.backgroundColor = "rgb(43, 43, 43)";
});
afterEach(() => {
  restoreLayout();
  document.body.style.backgroundColor = "";
  document.body.innerHTML = "";
});

const plugins = [[PrimeVue, { unstyled: true, pt: Classic }]] as never;

function job(over: Partial<JobDto> = {}): JobDto {
  return {
    id: 1,
    kind: "FIND_AND_CHECK",
    name: "Find and check: example.com",
    state: "RUNNING",
    status: "Checking 3 of 10",
    automatic: false,
    domain: D,
    silentSources: 0,
    ...over,
  };
}

function rowOf(host: string, over: Partial<HostResultInput> = {}): RowDto {
  return {
    result: hostResult({
      host,
      domain: D,
      status: "CHECKED",
      checkedAt: NOW - 60_000,
      ...over,
    }),
    marks: {},
  };
}

async function setup(
  over: Partial<Snapshot> = {},
  Component: Component = Toolbar,
): Promise<{ fake: FakeSdk; radar: Radar; w: VueWrapper }> {
  const fake = new FakeSdk();
  fake.handlers.snapshot = () => snapshot({ noticeSeen: true, ...over });
  const radar = useRadarState(fake.sdk, () => NOW);
  await settle();
  const w = mount(Component, {
    props: { radar },
    attachTo: document.body,
    global: { plugins },
  });
  await settle();
  return { fake, radar, w };
}

const type = async (w: VueWrapper, text: string): Promise<void> => {
  await w.find("#hr-domain").setValue(text);
};
const click = async (w: VueWrapper, sel: string): Promise<void> => {
  await w.find(sel).trigger("click");
  await settle();
};

describe("Toolbar", () => {
  it("Find and check sends the typed value and the Rescan box", async () => {
    const { w, fake, radar } = await setup();
    await type(w, "  example.com ");
    await w.find("#hr-rescan").setValue(true);
    expect(radar.state.rescan).toBe(true);
    await click(w, "[data-check]");
    expect(fake.argsOf("findAndCheck")).toEqual([["example.com", true]]);
    // The box unticks itself once the job is queued, and the table shows the domain.
    expect(radar.state.rescan).toBe(false);
    expect(radar.state.domain).toBe(D);
    expect(w.find<HTMLInputElement>("#hr-domain").element.value).toBe(D);

    await click(w, "[data-check]");
    expect(fake.argsOf("findAndCheck")[1]).toEqual(["example.com", false]);
  });

  it("the Find and check estimate counts fresh hosts by the page's clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW + 14 * 24 * 3_600_000);
    try {
      const { w } = await setup({
        rows: [rowOf("a.example.com"), rowOf("b.example.com")],
        meta: {
          line: { text: "", tryAgain: false, links: [] },
          footer: "",
          meta: {
            limits: {
              maxHosts: 50,
              hostsPerHour: 300,
              hostsLeft: 240,
              hostsPerSec: 5,
            },
          } as never,
        },
      });
      await type(w, D);
      // Both rows were checked a minute before the page's now: nothing to send, so no estimate.
      expect(w.find("[data-check]").attributes("title")).toBe(CHECK_TIP);
      await w.find("#hr-rescan").setValue(true);
      expect(w.find("[data-check]").attributes("title")).toContain(
        "Estimate: up to 2 hosts of the 240 left this hour.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("Enter in the field is Find and check; Find subdomains and Show saved scan have their own calls", async () => {
    const { w, fake, radar } = await setup();
    await type(w, "example.org");
    await w.find("#hr-domain").trigger("keydown", { key: "Enter" });
    await settle();
    expect(fake.argsOf("findAndCheck")).toEqual([["example.org", false]]);

    radar.state.rescan = true;
    await click(w, "[data-find]");
    expect(fake.argsOf("findSubdomains")).toEqual([["example.org", true]]);
    expect(radar.state.rescan).toBe(false);

    // A saved scan is never rescanned, and leaves the box as it was.
    radar.state.rescan = true;
    await click(w, "[data-saved]");
    expect(fake.argsOf("showSavedScan")).toEqual([["example.org"]]);
    expect(radar.state.rescan).toBe(true);
  });

  it("buttons are disabled with a Private project and say why in the tooltip", async () => {
    const { w, fake } = await setup({ project: project({ private: true }) });
    for (const sel of [
      "[data-find]",
      "[data-check]",
      "[data-saved]",
      "[data-scope-check]",
    ]) {
      const b = w.find<HTMLButtonElement>(sel);
      expect(b.element.disabled, sel).toBe(true);
      expect(b.attributes("title"), sel).toBe(PRIVATE_HINT);
      await b.trigger("click");
    }
    // Enter in the field sends nothing either, and the line under it says why.
    await type(w, "example.com");
    await w.find("#hr-domain").trigger("keydown", { key: "Enter" });
    await settle();
    expect(w.find("[data-domain-hint]").text()).toBe(PRIVATE_HINT);
    expect(fake.argsOf("findAndCheck")).toEqual([]);
    expect(fake.argsOf("findSubdomains")).toEqual([]);
    expect(fake.argsOf("showSavedScan")).toEqual([]);
    expect(fake.argsOf("checkInScope")).toEqual([]);
  });

  it("a refusal of the backend is shown and changes nothing", async () => {
    const { w, fake, radar } = await setup();
    fake.handlers.findAndCheck = () => {
      throw new Error("Private project");
    };
    radar.state.rescan = true;
    await type(w, "example.com");
    await click(w, "[data-check]");
    expect(fake.toasts).toEqual([
      {
        message: "The job could not be started: Private project",
        variant: "error",
      },
    ]);
    expect(radar.state.rescan).toBe(true);
    expect(radar.state.domain).toBeUndefined();
  });

  it("shows the plugin's own sentence, not Caido's RPC wrapper, when the backend refuses", async () => {
    const { w, fake } = await setup();
    fake.handlers.findSubdomains = () => {
      throw new Error(
        "RPC function 'findSubdomains' threw an error: Open a Caido project first. at here (plugin:11422:33)",
      );
    };
    await type(w, "example.com");
    await click(w, "[data-find]");
    expect(fake.toasts).toEqual([
      {
        message: "The job could not be started: Open a Caido project first.",
        variant: "error",
      },
    ]);
  });

  it("says up front that a project is needed, and turns the buttons off with that reason", async () => {
    const { w, fake, radar } = await setup({
      project: NONE,
    });
    expect(w.find("[data-no-project]").text()).toBe(NO_PROJECT_HINT);
    for (const sel of [
      "[data-find]",
      "[data-check]",
      "[data-saved]",
      "[data-scope-check]",
    ]) {
      const b = w.find<HTMLButtonElement>(sel);
      expect(b.element.disabled, sel).toBe(true);
      expect(b.attributes("title"), sel).toBe(NO_PROJECT_HINT);
    }
    await type(w, "example.com");
    await w.find("#hr-domain").trigger("keydown.enter");
    await settle();
    expect(fake.argsOf("findAndCheck")).toEqual([]);
    expect(fake.toasts).toEqual([]);

    // A project is opened: the page reads again and the line and the buttons follow.
    fake.handlers.snapshot = () => snapshot({ noticeSeen: true });
    fake.emit("radar:project", project());
    await settle();
    expect(radar.state.project.projectId).toBeDefined();
    expect(w.find("[data-no-project]").exists()).toBe(false);
    expect(w.find<HTMLButtonElement>("[data-check]").element.disabled).toBe(
      false,
    );
  });

  it("says why nothing was queued, in a line under the field", async () => {
    const { w, fake } = await setup();
    await click(w, "[data-check]");
    expect(w.find("[data-domain-hint]").exists()).toBe(false);
    await type(w, "not a domain!");
    await click(w, "[data-check]");
    expect(w.find("[data-domain-hint]").text()).toBe(NOT_A_DOMAIN);
    await type(w, "10.0.0.1");
    await click(w, "[data-check]");
    expect(w.find("[data-domain-hint]").text()).toBe(NOT_A_DOMAIN);
    await type(w, "printer.corp");
    await click(w, "[data-check]");
    expect(w.find("[data-domain-hint]").text()).toBe(
      "printer.corp is an internal name; the server cannot check it.",
    );
    expect(fake.argsOf("findAndCheck")).toEqual([]);
  });

  it("offers the domain of a host that was typed, and replaces the host's job with it", async () => {
    const fake = new FakeSdk();
    let jobs: JobDto[] = [];
    fake.handlers.snapshot = () =>
      snapshot({
        noticeSeen: true,
        jobs: { jobs, otherProjectJobs: 0 },
      });
    fake.handlers.findAndCheck = (text) => {
      jobs = [job({ id: 7, domain: String(text), state: "WAITING" })];
      fake.emit("radar:jobs", { jobs, otherProjectJobs: 0 });
    };
    const radar = useRadarState(fake.sdk, () => NOW);
    await settle();
    const w = mount(Toolbar, {
      props: { radar },
      attachTo: document.body,
      global: { plugins },
    });
    await type(w, "mail.example.com");
    await click(w, "[data-check]");
    expect(fake.argsOf("findAndCheck")).toEqual([["mail.example.com", false]]);
    expect(w.find("[data-domain-hint]").text()).toContain(
      isHost("mail.example.com", D),
    );
    expect(w.find("[data-scan-base]").text()).toBe("Scan example.com");

    await click(w, "[data-scan-base]");
    expect(fake.argsOf("cancelJob")).toEqual([[7]]);
    expect(fake.argsOf("findAndCheck")[1]).toEqual(["example.com", false]);
    expect(w.find("[data-domain-hint]").exists()).toBe(false);
    expect(radar.state.domain).toBe(D);
  });

  it("the domain chooser lists All domains and the domains of the table", async () => {
    const { w, radar } = await setup({
      rows: [
        rowOf("a.example.com"),
        {
          result: hostResult({
            host: "b.example.org",
            domain: "example.org",
            status: "FOUND",
          }),
          marks: {},
        },
      ],
    });
    const select = w.findComponent({ name: "Select" });
    expect(select.props("options")).toEqual([
      { label: ALL_DOMAINS, value: ALL_DOMAINS },
      { label: D, value: D },
      { label: "example.org", value: "example.org" },
    ]);
    expect(select.props("modelValue")).toBe(ALL_DOMAINS);
    await select.vm.$emit("update:modelValue", "example.org");
    expect(radar.state.domain).toBe("example.org");
    await select.vm.$emit("update:modelValue", ALL_DOMAINS);
    expect(radar.state.domain).toBeUndefined();
  });

  it("Check in-scope hosts asks before anything is sent, with the plan's numbers", async () => {
    const { w, fake, radar } = await setup();
    fake.handlers.checkInScope = () => ({
      hosts: ["a.example.com", "b.example.com"],
      recent: 1,
      internal: 2,
      hostsLeft: 1,
    });
    await click(w, "[data-scope-check]");
    expect(fake.argsOf("checkHosts")).toEqual([]);
    const ask = radar.state.ask;
    expect(ask?.question).toBe(
      scopeQuestion({ hosts: 2, recent: 1, internal: 2, hostsLeft: 1 }),
    );
    expect(ask?.question).toContain("Check 2 in-scope hosts from HTTP History");
    expect(ask?.question).toContain("the rest continue when the limit refills");
    radar.answer(false);
    expect(fake.argsOf("checkHosts")).toEqual([]);

    await click(w, "[data-scope-check]");
    radar.answer(true);
    await settle();
    expect(fake.argsOf("checkHosts")).toEqual([
      [["a.example.com", "b.example.com"], false],
    ]);
  });

  it("Check in-scope hosts says so when there is nothing to check", async () => {
    const { w, fake, radar } = await setup();
    fake.handlers.checkInScope = () => ({
      hosts: [],
      recent: 3,
      internal: 0,
    });
    await click(w, "[data-scope-check]");
    expect(radar.state.ask).toBeUndefined();
    expect(fake.toasts).toEqual([
      {
        message: scopeNothing({ hosts: 0, recent: 3, internal: 0 }),
        variant: "info",
      },
    ]);
    expect(fake.argsOf("checkHosts")).toEqual([]);
  });
});

describe("JobsStrip", () => {
  const jobsOf = (jobs: JobDto[], over: Partial<Snapshot> = {}) =>
    setup({ jobs: { jobs, otherProjectJobs: 0 }, ...over }, JobsStrip);

  it("shows the jobs of the project with their status, and Cancel for a running one", async () => {
    const { w, fake } = await jobsOf([
      job({ id: 1 }),
      job({
        id: 2,
        state: "WAITING",
        name: "Check hosts: 3 hosts",
        kind: "CHECK_HOSTS",
        status: "Waiting in plugin queue",
      }),
    ]);
    const rows = w.findAll("[data-job]");
    expect(rows.map((r) => r.find("[data-job-name]").text())).toEqual([
      "Find and check: example.com",
      "Check hosts: 3 hosts",
    ]);
    expect(rows[0]?.find("[data-job-status]").text()).toBe("Checking 3 of 10");
    await rows[0]?.find('[data-job-button="cancel"]').trigger("click");
    await settle();
    expect(fake.argsOf("cancelJob")).toEqual([[1]]);
  });

  it("offers the buttons each state allows", async () => {
    const { w } = await jobsOf([
      job({ id: 1, state: "RETRYING" }),
      job({ id: 2, state: "FAILED" }),
      job({ id: 3, state: "DONE" }),
      job({ id: 4, state: "CANCELLED" }),
    ]);
    const labels = w
      .findAll("[data-job]")
      .map((r) => r.findAll("button").map((b) => b.text()));
    expect(labels).toEqual([["Retry now", "Stop"], ["Retry"], [], []]);
    // Finished jobs go together: the backend removes them all at once.
    expect(w.find("[data-remove-finished]").exists()).toBe(true);
  });

  it("Retry asks the backend, and Remove finished removes the finished jobs", async () => {
    const { w, fake } = await jobsOf([
      job({ id: 2, state: "FAILED" }),
      job({ id: 3, state: "DONE" }),
    ]);
    await click(w, '[data-job-button="retry"]');
    expect(fake.argsOf("retryJob")).toEqual([[2]]);
    await click(w, "[data-remove-finished]");
    expect(fake.argsOf("removeFinished")).toEqual([[]]);
  });

  it("Retry is off with a Private project and says why", async () => {
    const { w, fake } = await jobsOf(
      [job({ id: 2, state: "FAILED" }), job({ id: 3, state: "RUNNING" })],
      { project: project({ private: true }) },
    );
    const retry = w.find<HTMLButtonElement>('[data-job-button="retry"]');
    expect(retry.element.disabled).toBe(true);
    expect(retry.attributes("title")).toBe(PRIVATE_HINT);
    await retry.trigger("click");
    expect(fake.argsOf("retryJob")).toEqual([]);
    // Stopping a job sends nothing, so Cancel stays on.
    expect(
      w.find<HTMLButtonElement>('[data-job-button="cancel"]').element.disabled,
    ).toBe(false);
  });

  it("shows the pending findings text", async () => {
    const { w } = await jobsOf([], {
      pending: {
        projects: [
          { projectId: "p2", projectName: "Beta", findings: 3, ifInScope: 0 },
          { projectId: "p3", projectName: "Gamma", findings: 2, ifInScope: 1 },
          { projectId: "p4", findings: 1, ifInScope: 0 },
        ],
      },
      jobs: { jobs: [], otherProjectJobs: 2 },
    });
    const lines = w.findAll("[data-pending]").map((l) => l.text());
    // All three arguments reach pendingText: with findings that wait for their scope the count is "up to".
    expect(lines).toEqual([
      "3 findings wait until Beta is open",
      "Up to 3 findings wait until Gamma is open",
      "1 finding waits until another project is open",
    ]);
    expect(lines[1]).toBe(pendingText(2, "Gamma", 1));
    expect(w.find("[data-other-jobs]").text()).toBe(otherProjectJobs(2));
    expect(w.find("[data-other-jobs]").text()).toBe("2 jobs in other projects");
  });

  it("shows nothing while there is nothing to show", async () => {
    const { w } = await jobsOf([]);
    expect(w.find("[data-jobs]").exists()).toBe(false);
  });

  it("job names and statuses from the server show as text", async () => {
    const evil = '<img src=x onerror="alert(1)">';
    const { w } = await jobsOf([job({ name: evil, status: evil })]);
    expect(w.find("[data-job-name]").text()).toBe(evil);
    expect(w.find("[data-job-status]").text()).toBe(evil);
    expect(w.find("[data-jobs] img").exists()).toBe(false);
  });
});

describe("RadarPage", () => {
  const saved = job({
    id: 5,
    kind: "SAVED_SCAN",
    state: "DONE",
    status:
      "Saved scan from 2026-11-26, nothing was checked now. 3 hosts, 1 with leaks.",
  });
  const rows = [
    rowOf("example.com", { stealer: 2 }),
    rowOf("a.example.com"),
    rowOf("b.example.com"),
  ];

  it("Fresh check is never pressed automatically", async () => {
    const { w, fake, radar } = await setup(
      {
        rows,
        jobs: { jobs: [saved], otherProjectJobs: 0 },
        meta: {
          line: { text: "", tryAgain: false, links: [] },
          footer: "",
        },
      },
      RadarPage,
    );
    radar.state.domain = D;
    await settle();
    expect(w.find("[data-fresh]").exists()).toBe(true);
    // Further jobs events, a reload and a project change press nothing.
    fake.emit("radar:jobs", { jobs: [saved], otherProjectJobs: 0 });
    await radar.reload();
    await settle();
    expect(fake.argsOf("findAndCheck")).toEqual([]);
    expect(fake.argsOf("checkHosts")).toEqual([]);
    expect(w.find("[data-fresh]").exists()).toBe(true);

    // Only the user's click asks for the check, and never with Rescan.
    await w.find("[data-fresh]").trigger("click");
    await settle();
    expect(fake.argsOf("findAndCheck")).toEqual([[D, false]]);
  });

  it("Fresh check is off with a Private project", async () => {
    const { w, fake } = await setup(
      {
        rows,
        project: project({ private: true }),
        jobs: { jobs: [saved], otherProjectJobs: 0 },
      },
      RadarPage,
    );
    const b = w.find<HTMLButtonElement>("[data-fresh]");
    expect(b.element.disabled).toBe(true);
    expect(b.attributes("title")).toBe(PRIVATE_HINT);
    await b.trigger("click");
    expect(fake.argsOf("findAndCheck")).toEqual([]);
  });

  it("shows the domain card above the table, as text", async () => {
    const domains: DomainDto[] = [
      {
        domain: D,
        card: domainCard({
          emails: 120,
          urls: 45,
          risk: "<b>High</b>",
          found: 312,
          checked: 300,
        }),
        history: DOMAIN_HISTORY_EMPTY,
      },
    ];
    const { w, radar } = await setup({ rows, domains }, RadarPage);
    // The overview of all domains has no card; a domain has.
    expect(w.find("[data-card]").exists()).toBe(false);
    radar.state.domain = D;
    await settle();
    const text = w.find("[data-card]").text();
    expect(text).toContain("120 emails and 45 URLs in breached databases");
    expect(text).toContain("<b>High</b>");
    expect(w.find("[data-card] b").exists()).toBe(false);
  });

  describe("the stale filter's Check again button", () => {
    const old = (host: string) =>
      rowOf(host, { checkedAt: NOW - 8 * 24 * 3_600_000 });

    it("shows the count and checks the listed hosts again", async () => {
      const { w, fake, radar } = await setup(
        {
          rows: [
            old("a.example.com"),
            old("b.example.com"),
            rowOf("c.example.com"),
          ],
        },
        RadarPage,
      );
      radar.state.domain = D;
      await settle();
      expect(w.find("[data-stale]").exists()).toBe(false);
      radar.state.show = "STALE";
      await settle();
      expect(w.find("[data-stale]").text()).toBe(staleLabel(2));
      expect(w.find("[data-stale]").text()).toBe("Check again (2)");
      await click(w, "[data-stale]");
      expect(fake.argsOf("checkHosts")).toEqual([
        [["a.example.com", "b.example.com"], true],
      ]);
    });

    it("asks with this hour's allowance, asked afresh, when more than 50 are listed", async () => {
      const rows = Array.from({ length: 51 }, (_, i) =>
        old(`h${i}.example.com`),
      );
      const { w, fake, radar } = await setup({ rows }, RadarPage);
      radar.state.domain = D;
      radar.state.show = "STALE";
      await settle();
      await click(w, "[data-stale]");
      // The limits are asked again before the question; nothing is sent yet.
      expect(fake.argsOf("checkServer")).toHaveLength(1);
      expect(fake.argsOf("checkHosts")).toEqual([]);
      expect(w.find("[data-confirm]").text()).toContain(
        "Check 51 hosts again? Their last check is more than 7 days old.",
      );
      radar.answer(true);
      await settle();
      expect(fake.argsOf("checkHosts")).toHaveLength(1);
      expect(fake.argsOf("checkHosts")[0]?.[1]).toBe(true);
    });

    it("is off with a Private project", async () => {
      const { w, fake, radar } = await setup(
        { rows: [old("a.example.com")], project: project({ private: true }) },
        RadarPage,
      );
      radar.state.domain = D;
      radar.state.show = "STALE";
      await settle();
      const b = w.find<HTMLButtonElement>("[data-stale]");
      expect(b.element.disabled).toBe(true);
      expect(b.attributes("title")).toBe(PRIVATE_HINT);
      await b.trigger("click");
      expect(fake.argsOf("checkHosts")).toEqual([]);
    });
  });
});
