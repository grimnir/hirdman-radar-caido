/* eslint-disable compat/compat -- tests run in Node */
import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import {
  breachSource,
  type ColumnId,
  COLUMNS,
  DEFAULT_OPTIONS,
  finding,
  HEADER_TIPS,
  hostResult,
  type HostResultInput,
  PRIVATE_HINT,
  type RowView,
  type ShowFilter,
} from "core";
import PrimeVue from "primevue/config";
import type { JobDto, RowDto, Snapshot } from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ResultsTable from "../src/components/ResultsTable.vue";
import { css, riskText } from "../src/components/risk-colors";
import { type Radar, useRadarState } from "../src/state/radar-state";
import {
  EMPTY,
  emptyText,
  NO_PROJECT_HINT,
  searchTip,
  WORKING,
} from "../src/texts";

import { FakeSdk, project, settle, snapshot } from "./fakes/fake-sdk";
import { fakeLayout } from "./fakes/layout";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const D = "example.com";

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
      checkedAt: NOW - 60_000,
      ...over,
    }),
    marks,
  };
}

const high = (name = "Leak") =>
  finding({
    kind: "k",
    severity: "high",
    confidence: "tentative",
    name,
    detail: "",
    background: "",
    remediation: "",
    review: undefined,
  });

let restoreLayout: () => void;
beforeEach(() => {
  restoreLayout = fakeLayout();
  // The table's background decides the risk colours: a dark theme.
  document.body.style.backgroundColor = "rgb(43, 43, 43)";
});
afterEach(() => {
  restoreLayout();
  document.body.style.backgroundColor = "";
  document.body.innerHTML = "";
});

interface Setup {
  fake: FakeSdk;
  radar: Radar;
  w: VueWrapper;
  selected: () => string[];
}

async function table(
  rows: RowDto[],
  over: Partial<Snapshot> = {},
  domain: string | false = D,
): Promise<Setup> {
  const fake = new FakeSdk();
  fake.handlers.snapshot = () => snapshot({ rows, ...over });
  const radar = useRadarState(fake.sdk, () => NOW);
  await settle();
  radar.state.domain = domain === false ? undefined : domain;
  const chosen: { hosts: string[] } = { hosts: [] };
  const w = mount(ResultsTable, {
    props: {
      radar,
      selection: [],
      "onUpdate:selection": (rows: RowView[]) => {
        chosen.hosts = rows.map((r) => r.host);
        void w.setProps({ selection: rows });
      },
    },
    attachTo: document.body,
    global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
  });
  await settle();
  return { fake, radar, w, selected: () => chosen.hosts };
}

/** The shown rows as cell texts by column. */
function shown(w: VueWrapper): Record<ColumnId, string>[] {
  return w.findAll("tbody tr[role=row]").map((tr) => {
    const out: Partial<Record<ColumnId, string>> = {};
    for (const c of COLUMNS) {
      out[c] = tr.find(`[data-col="${c}"]`).text();
    }
    return out as Record<ColumnId, string>;
  });
}

const hosts = (w: VueWrapper): string[] => shown(w).map((r) => r.Host);

function cell(w: VueWrapper, host: string, column: ColumnId) {
  const tr = w
    .findAll("tbody tr[role=row]")
    .find((r) => r.find('[data-col="Host"]').text() === host);
  if (tr === undefined) throw new Error(`no row for ${host}`);
  return tr.find<HTMLElement>(`[data-col="${column}"]`);
}

async function setSearch(w: VueWrapper, text: string): Promise<void> {
  await w.find("#hr-search").setValue(text);
  await settle();
}

describe("ResultsTable", () => {
  it("renders the 16 columns in order", async () => {
    const { w } = await table([rowOf("a.example.com")]);
    expect(COLUMNS).toHaveLength(16);
    expect(w.findAll("thead th").map((th) => th.text())).toEqual([...COLUMNS]);
    expect(Object.keys(shown(w)[0] ?? {})).toEqual([...COLUMNS]);
  });

  it("search 'stealer>0' leaves only rows with infostealer records", async () => {
    const { w } = await table([
      rowOf("a.example.com", { stealer: 3 }),
      rowOf("b.example.com"),
      rowOf("c.example.com", { stealer: 1 }),
      // Not checked: it has no count, so it matches no comparison.
      rowOf("d.example.com", { status: "FOUND" }),
    ]);
    expect(hosts(w)).toHaveLength(4);
    await setSearch(w, "stealer>0");
    expect(hosts(w).sort()).toEqual(["a.example.com", "c.example.com"]);
    await setSearch(w, "");
    expect(hosts(w)).toHaveLength(4);
  });

  it("server text in a finding name shows as text", async () => {
    const markup = "<img src=x>";
    // A host name is traffic text too; no column draws a finding name, so the same string is also the host.
    const { w } = await table([
      rowOf(markup, { findings: [high(markup)], stealer: 1 }),
    ]);
    expect(cell(w, markup, "Host").element.textContent).toBe(markup);
    expect(w.find("table img").exists()).toBe(false);
    expect(document.body.querySelector("img")).toBeNull();
  });

  it("shows the rows of the chosen domain only, in the start here order", async () => {
    const { w, radar } = await table([
      rowOf("z.example.com", { stealer: 5 }),
      rowOf("a.example.com"),
      rowOf("x.example.org", { domain: "example.org", stealer: 9 }),
    ]);
    expect(hosts(w)).toEqual(["z.example.com", "a.example.com"]);
    radar.state.domain = "example.org";
    await settle();
    expect(hosts(w)).toEqual(["x.example.org"]);
  });

  it("the Show chooser narrows the rows with core's filter", async () => {
    const { w, radar } = await table([
      rowOf("a.example.com", { stealer: 2, findings: [high()] }),
      rowOf("b.example.com"),
    ]);
    radar.state.show = "WITH_LEAKS";
    await settle();
    expect(hosts(w)).toEqual(["a.example.com"]);
    const chooser = w.find("#hr-show");
    expect(chooser.text()).toBe("With leaks");
  });

  it("one scope set filters and orders the rows", async () => {
    const rows = [
      rowOf("a.example.com", {}, { inScope: false }),
      rowOf("b.example.com", {}, { inScope: true }),
    ];
    // No scope is selected: the marks' scope is ignored, so In scope keeps both and the Scope column is blank.
    const none = await table(rows);
    none.radar.state.show = "IN_SCOPE";
    await settle();
    expect(hosts(none.w)).toEqual(["a.example.com", "b.example.com"]);
    expect(shown(none.w).map((r) => r.Scope)).toEqual(["", ""]);
    none.w.unmount();
    // A scope is selected: the out-of-scope host is left out by the filter, and is listed last without it.
    const set = await table(rows, { project: project({ scopeId: "s1" }) });
    expect(hosts(set.w)).toEqual(["b.example.com", "a.example.com"]);
    set.radar.state.show = "IN_SCOPE";
    await settle();
    expect(hosts(set.w)).toEqual(["b.example.com"]);
    expect(shown(set.w).map((r) => r.Scope)).toEqual(["in"]);
  });

  it("clicking a header sorts and a third click goes back to the start here order", async () => {
    const { w } = await table([
      rowOf("a.example.com", { stealer: 10 }),
      rowOf("b.example.com", { stealer: 9 }),
      rowOf("c.example.com", { stealer: 100 }),
    ]);
    const start = hosts(w);
    const th = () =>
      w.findAll("thead th").find((h) => h.text() === "Infostealer");
    await th()?.trigger("click");
    await settle();
    expect(hosts(w)).toEqual([
      "b.example.com",
      "a.example.com",
      "c.example.com",
    ]);
    await th()?.trigger("click");
    await settle();
    expect(hosts(w)).toEqual([
      "c.example.com",
      "a.example.com",
      "b.example.com",
    ]);
    await th()?.trigger("click");
    await settle();
    expect(hosts(w)).toEqual(start);
  });

  it("headersExplainTheirColumns", async () => {
    const { w } = await table([rowOf("a.example.com")]);
    const tips = w
      .findAll("thead th")
      .map((th) => th.find("[data-header]").attributes("title"));
    expect(tips).toEqual(COLUMNS.map((c) => HEADER_TIPS[c]));
    expect(tips[0]).toContain("Where to start, P1 first");
    expect(tips[0]).not.toContain("Burp");
    // The Host column has no tip.
    expect(tips[1]).toBeUndefined();
  });

  it("theStartHereCellTipListsTheReasons", async () => {
    const { w } = await table([
      rowOf("a.example.com", { stealer: 5, findings: [high()] }),
    ]);
    expect(cell(w, "a.example.com", "Start").attributes("title")).toBe(
      "P3: 5 infostealer records",
    );
    expect(cell(w, "a.example.com", "Start").text()).toBe("P3");
  });

  it("theLatestBreachCellTipListsTheSources", async () => {
    const { w } = await table([
      rowOf("a.example.com", {
        stealer: 1,
        findings: [high()],
        sources: [breachSource("Stealer Logs", "2024-03", 4)],
      }),
    ]);
    expect(cell(w, "a.example.com", "Latest breach").attributes("title")).toBe(
      "Breach sources: Stealer Logs 4 (2024-03). Newer leaks may exist: not every record is dated." +
        " Infostealer records and some sources carry no date, so an empty date does not mean an old leak.",
    );
    // A cell a fixed layout can cut shows its text in the tooltip, after its own tip.
    expect(cell(w, "a.example.com", "Host").attributes("title")).toBe(
      "a.example.com",
    );
    expect(cell(w, "a.example.com", "Status").attributes("title")).toBe(
      "Checked 2026-11-30 11:59 UTC\n" +
        cell(w, "a.example.com", "Status").text(),
    );
  });

  it("theTriageTooltipIsTheNote", async () => {
    const { w } = await table([
      rowOf("a.example.com", {
        triage: { status: "DONE", note: "Checked by hand." },
      }),
    ]);
    expect(cell(w, "a.example.com", "Triage").attributes("title")).toBe(
      "Note: Checked by hand.",
    );
  });
});

describe("ResultsTable, colours", () => {
  const dark = true;

  it("rendererIsNotHtml", async () => {
    const markup = "<b>x</b>";
    const { w } = await table([
      rowOf(markup, {
        login: { kind: "KNOWN_PATH", label: "<i>VPN</i>", path: "/" },
      }),
    ]);
    for (const c of COLUMNS) {
      const span = cell(w, markup, c);
      expect(span.element.children).toHaveLength(0);
    }
    expect(cell(w, markup, "Login page").text()).toBe("<i>VPN</i>");
    expect(w.find("tbody b, tbody i").exists()).toBe(false);
  });

  it("riskWordAndNonZeroCountsAreColored", async () => {
    const { w } = await table([
      rowOf("a.example.com", {
        stealer: 3,
        personal: 5,
        dbRecords: 9,
        findings: [high()],
      }),
      rowOf("b.example.com", {
        work: 2,
        findings: [
          finding({
            kind: "m",
            severity: "medium",
            confidence: "tentative",
            name: "M",
            detail: "",
            background: "",
            remediation: "",
            review: undefined,
          }),
        ],
      }),
    ]);
    const color = (host: string, c: ColumnId) =>
      cell(w, host, c).element.style.color;
    const HIGH = css(riskText("HIGH", dark) as never);
    const MEDIUM = css(riskText("MEDIUM", dark) as never);
    expect(cell(w, "a.example.com", "Risk").text()).toBe("High");
    expect(color("a.example.com", "Risk")).toBe(HIGH);
    expect(color("a.example.com", "Infostealer")).toBe(HIGH);
    expect(color("a.example.com", "Work")).toBe("");
    expect(color("a.example.com", "Host logins")).toBe(MEDIUM);
    expect(color("a.example.com", "DB")).toBe("");
    expect(color("a.example.com", "Host")).toBe("");
    expect(color("b.example.com", "Risk")).toBe(MEDIUM);
    expect(color("b.example.com", "Work")).toBe(HIGH);
    expect(color("b.example.com", "Infostealer")).toBe("");
  });

  it("noneAndLowRiskStayNeutral", async () => {
    const { w } = await table([
      rowOf("a.example.com", {
        findings: [
          finding({
            kind: "l",
            severity: "low",
            confidence: "tentative",
            name: "L",
            detail: "",
            background: "",
            remediation: "",
            review: undefined,
          }),
        ],
      }),
      rowOf("b.example.com"),
    ]);
    expect(cell(w, "a.example.com", "Risk").text()).toBe("Low");
    expect(cell(w, "a.example.com", "Risk").element.style.color).toBe("");
    expect(cell(w, "b.example.com", "Risk").text()).toBe("");
  });

  it("riskColorsFollowTheCellBackground", async () => {
    document.body.style.backgroundColor = "rgb(238, 238, 238)";
    const { w } = await table([
      rowOf("a.example.com", { stealer: 3, findings: [high()] }),
    ]);
    // A light theme: the light variant of the colour.
    expect(cell(w, "a.example.com", "Risk").element.style.color).toBe(
      css(riskText("HIGH", false) as never),
    );
    w.unmount();
    // A background no risk colour reads on: the theme's text colour.
    document.body.style.backgroundColor = "rgb(128, 128, 128)";
    const grey = await table([
      rowOf("a.example.com", { stealer: 3, findings: [high()] }),
    ]);
    expect(cell(grey.w, "a.example.com", "Risk").element.style.color).toBe("");
  });

  it("aRecentBreachCellGetsASoftBackgroundThatStaysReadable", async () => {
    const { w } = await table([
      rowOf("new.example.com", {
        stealer: 1,
        findings: [high()],
        sources: [breachSource("S", "2026-09", 4)],
      }),
      rowOf("old.example.com", {
        stealer: 1,
        findings: [high()],
        sources: [breachSource("S", "2019-01", 4)],
      }),
    ]);
    expect(
      cell(w, "new.example.com", "Latest breach").element.style.background,
    ).not.toBe("");
    expect(
      cell(w, "old.example.com", "Latest breach").element.style.background,
    ).toBe("");
    expect(cell(w, "new.example.com", "Host").element.style.background).toBe(
      "",
    );
  });

  it("selectedRowsUseTheSelectionColors", async () => {
    const { w } = await table([
      rowOf("a.example.com", { stealer: 3, findings: [high()] }),
    ]);
    expect(cell(w, "a.example.com", "Risk").element.style.color).not.toBe("");
    await w.find("tbody tr[role=row]").trigger("click");
    await settle();
    expect(cell(w, "a.example.com", "Risk").element.style.color).toBe("");
  });

  it("countsAreRightAlignedWithThousandsSeparators", async () => {
    const { w } = await table([
      rowOf("a.example.com", {
        stealer: 10016,
        work: 1234,
        dbRecords: 43778,
        findings: [high()],
      }),
      rowOf("b.example.com", { status: "FOUND" }),
    ]);
    expect(cell(w, "a.example.com", "Infostealer").text()).toBe("10,016");
    expect(cell(w, "a.example.com", "Work").text()).toBe("1,234");
    expect(cell(w, "a.example.com", "Host logins").text()).toBe("0");
    expect(cell(w, "a.example.com", "DB").text()).toBe("43,778");
    for (const c of ["Infostealer", "Work", "Host logins", "DB"] as const) {
      expect(cell(w, "a.example.com", c).classes()).toContain("text-right");
      expect(cell(w, "b.example.com", c).classes()).toContain("text-right");
      expect(cell(w, "b.example.com", c).text()).toBe("");
    }
    expect(cell(w, "a.example.com", "Host").classes()).not.toContain(
      "text-right",
    );
  });
});

describe("ResultsTable, selection", () => {
  it("selectionIsByHostAndSurvivesRefresh", async () => {
    const { w, fake, selected } = await table([
      rowOf("a.example.com"),
      rowOf("b.example.com"),
    ]);
    const second = w.findAll("tbody tr[role=row]")[1];
    await second?.trigger("click");
    await settle();
    expect(selected()).toEqual(["b.example.com"]);
    // A new high-risk host takes the first place; the selection stays with its host.
    fake.emit("radar:rows", {
      projectId: project().projectId ?? "",
      rows: [rowOf("0.example.com", { stealer: 9, findings: [high()] })],
      removed: [],
    });
    await settle();
    expect(hosts(w)[0]).toBe("0.example.com");
    expect(selected()).toEqual(["b.example.com"]);
    const marked = w
      .findAll("tbody tr[role=row]")
      .filter((r) => r.attributes("aria-selected") === "true")
      .map((r) => r.find('[data-col="Host"]').text());
    expect(marked).toEqual(["b.example.com"]);
    // The host goes: nothing is selected any more.
    fake.emit("radar:rows", {
      projectId: project().projectId ?? "",
      rows: [],
      removed: ["b.example.com"],
    });
    await settle();
    expect(selected()).toEqual([]);
  });

  it("Enter in the table asks for the details", async () => {
    const { w } = await table([rowOf("a.example.com")]);
    await w.find("tbody tr[role=row]").trigger("click");
    await settle();
    await w.find("[data-table]").trigger("keydown", { key: "Enter" });
    expect(w.emitted("details")).toHaveLength(1);
  });
});

describe("ResultsTable, scrolling", () => {
  it("renders only a window of 10 000 rows", async () => {
    const rows = Array.from({ length: 10_000 }, (_, i) =>
      rowOf(`h${i}.example.com`, { stealer: i % 7 }),
    );
    const started = performance.now();
    const { w } = await table(rows);
    const took = performance.now() - started;
    const drawn = w.findAll("tbody tr[role=row]").length;
    expect(drawn).toBeGreaterThan(10);
    expect(drawn).toBeLessThan(100);
    expect(w.find("[data-summary]").text()).toBe("10000 hosts, 0 with leaks");
    // Not a timing test of the browser, but a table that drew all rows would be far off this.
    expect(took).toBeLessThan(5000);
    // A filter and a sort still work on the whole set and still draw a window.
    await setSearch(w, "stealer>5");
    expect(w.findAll("tbody tr[role=row]").length).toBeLessThan(100);
  });
});

describe("ResultsTable, search and empty state", () => {
  it("theSearchFieldHasALabelAndAGrammarTip", async () => {
    const { w } = await table([rowOf("a.example.com")]);
    expect(w.find("label[for=hr-search]").text()).toBe("Search");
    const tip = w.find("#hr-search").attributes("title") ?? "";
    for (const part of [
      "host:",
      "stealer>0",
      "work>=10",
      "scope:in",
      "scope:out",
      "login:any",
      "status:failed",
      "type:remote",
      "breach>=2025",
    ]) {
      expect(tip).toContain(part);
    }
    expect(tip).toContain(searchTip(false));
    expect(w.find("#hr-search").attributes("placeholder")).toBe(
      "host or host:vpn stealer>0",
    );
  });

  it("a search that does not parse marks the field and narrows nothing", async () => {
    const { w } = await table([rowOf("a.example.com"), rowOf("b.example.com")]);
    await setSearch(w, "stealer>x");
    expect(hosts(w)).toHaveLength(2);
    const tip = w.find("#hr-search").attributes("title") ?? "";
    expect(tip.startsWith('Not a number: "stealer>x".')).toBe(true);
    expect(w.find("#hr-search").attributes("aria-invalid")).toBe("true");
  });

  it("controlFJumpsToTheSearchFieldOnTheRadarPageOnly", async () => {
    const { w } = await table([rowOf("a.example.com")]);
    const box = w.find<HTMLInputElement>("#hr-search").element;
    await setSearch(w, "vpn");
    box.setSelectionRange(0, 0);
    const press = (init: KeyboardEventInit): KeyboardEvent => {
      const e = new KeyboardEvent("keydown", {
        key: "f",
        cancelable: true,
        bubbles: true,
        ...init,
      });
      document.dispatchEvent(e);
      return e;
    };
    // Cmd+F on a Mac, Ctrl+F elsewhere: exactly one of them, and nothing else with it.
    const mac = /Mac/i.test(navigator.platform);
    const wrong = press(mac ? { ctrlKey: true } : { metaKey: true });
    expect(wrong.defaultPrevented).toBe(false);
    expect(
      press({
        ...(mac ? { metaKey: true } : { ctrlKey: true }),
        shiftKey: true,
      }).defaultPrevented,
    ).toBe(false);
    const right = press(mac ? { metaKey: true } : { ctrlKey: true });
    expect(right.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(0);
    expect(box.selectionEnd).toBe(3);
    // Page not on screen: the key is Caido's own.
    w.unmount();
    const away = press(mac ? { metaKey: true } : { ctrlKey: true });
    expect(away.defaultPrevented).toBe(false);
  });

  it("controlF is left alone while the settings are shown", async () => {
    const { w, radar } = await table([rowOf("a.example.com")]);
    radar.state.view = "settings";
    const e = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: !/Mac/i.test(navigator.platform),
      metaKey: /Mac/i.test(navigator.platform),
      cancelable: true,
    });
    document.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    w.unmount();
  });

  it("anEmptyTableSaysWhy", () => {
    const f = (
      domain: string | undefined,
      filter: ShowFilter,
      label: string,
      shownRows: number,
      total: number,
      anyStored: boolean,
      working: boolean,
      search = "",
    ) =>
      emptyText(
        domain,
        label,
        filter === "ALL",
        shownRows,
        total,
        anyStored,
        working,
        search,
      );
    expect(f(D, "ALL", "All", 3, 3, true, true)).toBeUndefined();
    expect(f(undefined, "ALL", "All", 0, 0, false, false)).toBe(EMPTY);
    expect(f(D, "ALL", "All", 0, 0, false, false)).toBe(EMPTY);
    expect(f(undefined, "ALL", "All", 0, 0, false, true)).toBe(WORKING);
    expect(f(D, "ALL", "All", 0, 0, true, true)).toBe(
      "Results for example.com appear here as hosts are checked.",
    );
    expect(f(D, "FAILED", "Check failed", 0, 9, true, true)).toBe(
      'No hosts match "Check failed". 9 hosts in total.',
    );
    expect(f(D, "WITH_LEAKS", "With leaks", 0, 1, true, false)).toBe(
      'No hosts match "With leaks". 1 host in total.',
    );
    expect(f(D, "ALL", "All", 0, 0, true, false)).toBe(
      "No results for example.com.",
    );
  });

  it("emptyTextNamesTheSearch", () => {
    expect(emptyText(D, "All", true, 0, 9, true, true, "vpn")).toBe(
      "No hosts match the search. 9 hosts in total.",
    );
    expect(emptyText(D, "Check failed", false, 0, 1, true, true, "vpn")).toBe(
      'No hosts match "Check failed" and the search. 1 host in total.',
    );
    expect(emptyText(D, "Check failed", false, 0, 9, true, true, "")).toBe(
      'No hosts match "Check failed". 9 hosts in total.',
    );
  });

  it("aFilterThatHidesEveryRowSaysSoAndShowAllClearsIt", async () => {
    const { w, radar } = await table([
      rowOf("a.example.com"),
      rowOf("b.example.com"),
    ]);
    expect(w.find("[data-empty]").exists()).toBe(false);
    radar.state.show = "WITH_LEAKS";
    radar.state.search = "a";
    await settle();
    expect(w.find("[data-empty]").exists()).toBe(true);
    expect(w.find("[data-empty-text]").text()).toBe(
      'No hosts match "With leaks" and the search. 2 hosts in total.',
    );
    await w.find("[data-show-all]").trigger("click");
    await settle();
    expect(radar.state.show).toBe("ALL");
    expect(radar.state.search).toBe("");
    expect(w.find("[data-empty]").exists()).toBe(false);
    expect(hosts(w)).toHaveLength(2);
  });

  it("emptyStateUntilThereAreResults", async () => {
    const { w, radar, fake } = await table([], {}, false);
    expect(w.find("[data-empty-text]").text()).toBe(EMPTY);
    expect(w.find("[data-show-all]").exists()).toBe(false);
    fake.emit("radar:rows", {
      projectId: radar.state.project.projectId ?? "",
      rows: [rowOf("a.example.com")],
      removed: [],
    });
    await settle();
    radar.state.domain = D;
    await settle();
    expect(w.find("[data-empty]").exists()).toBe(false);
    expect(w.find("[data-summary]").text()).toBe("1 host, 0 with leaks");
  });

  it("a Show filter with no domain open is off", async () => {
    const { w } = await table([rowOf("a.example.com")], {}, false);
    expect(w.find("#hr-search").attributes("disabled")).toBeDefined();
  });
});

describe("ResultsTable, overview of all domains", () => {
  const rows = [
    rowOf("example.com", { stealer: 4, findings: [high()] }),
    rowOf("a.example.com"),
    rowOf("x.example.org", { domain: "example.org", status: "FOUND" }),
  ];

  it("shows one row per domain and the summary of all of them", async () => {
    const { w } = await table(rows, {}, false);
    const body = w.findAll("[data-overview] tbody tr[role=row]");
    expect(body).toHaveLength(2);
    expect(body[0]?.find('[data-col="Domain"]').text()).toBe("example.com");
    expect(body[0]?.find('[data-col="Hosts"]').text()).toBe("2");
    expect(body[0]?.find('[data-col="With leaks"]').text()).toBe("1");
    expect(w.find("[data-summary]").text()).toBe(
      "2 domains, 3 hosts, 1 with leaks",
    );
    expect(w.find("[data-overview]").attributes("title")).toBe(
      "Double-click a domain, or press Enter, to open it.",
    );
  });

  it("a double click opens the domain", async () => {
    const { w, radar } = await table(rows, {}, false);
    await w
      .findAll("[data-overview] tbody tr[role=row]")[1]
      ?.trigger("dblclick");
    await settle();
    expect(radar.state.domain).toBe("example.org");
    expect(hosts(w)).toEqual(["x.example.org"]);
  });

  it("the domain risk of the server is shown as text", async () => {
    const markup = "<img src=x>";
    const { w } = await table(
      [rowOf("example.com")],
      {
        domains: [
          {
            domain: D,
            card: { risk: markup } as never,
            history: { entries: [] },
          },
        ],
      },
      false,
    );
    const risk = w.find('[data-overview] [data-col="Domain risk"]');
    expect(risk.element.textContent).toBe(
      markup.slice(0, 1).toUpperCase() + markup.slice(1),
    );
    expect(w.find("[data-overview] img").exists()).toBe(false);
  });
});

const LOGIN = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote",
} as const;

function job(over: Partial<JobDto> = {}): JobDto {
  return {
    id: 1,
    kind: "FIND_AND_CHECK",
    name: "Find and check: example.com",
    state: "DONE",
    status: "Done",
    automatic: false,
    domain: D,
    silentSources: 0,
    ...over,
  };
}

const links = (w: VueWrapper) =>
  w
    .findAll("[data-done-link]")
    .map((l) => [l.attributes("data-action"), l.text()]);

describe("SummaryLine, the done line", () => {
  const scanned = [
    rowOf("example.com", { stealer: 2, findings: [high()], login: LOGIN }),
    rowOf("a.example.com", { status: "FOUND", checkedAt: undefined }),
    rowOf("b.example.com", { status: "FOUND", checkedAt: undefined }),
  ];

  it("says what the check found and offers the next steps", async () => {
    const { w } = await table(scanned, {
      jobs: { jobs: [job({ silentSources: 2 })], otherProjectJobs: 0 },
    });
    expect(w.find("[data-done-text]").text()).toBe(
      "Done: example.com, 1 of 3 hosts with leaks.",
    );
    expect(links(w)).toEqual([
      ["show-login-leaks", "1 with a login page: show"],
      ["check-top", "2 not checked: check the 2 most important"],
      ["rescan-domain", "2 sources didn't answer: find again with Rescan"],
    ]);
  });

  it("done line links call the matching backend method", async () => {
    const { w, fake, radar } = await table(scanned, {
      jobs: { jobs: [job({ silentSources: 1 })], otherProjectJobs: 0 },
    });
    const click = async (action: string) => {
      await w
        .find(`[data-done-link][data-action="${action}"]`)
        .trigger("click");
      await settle();
    };
    radar.state.domain = "example.org";
    radar.state.search = "left over";
    await click("show-login-leaks");
    expect(radar.state.domain).toBe(D);
    expect(radar.state.show).toBe("LOGIN_WITH_LEAKS");
    // A search left from before would hide the rows the link counted.
    expect(radar.state.search).toBe("");
    expect(fake.calls).toHaveLength(1);

    await click("check-top");
    expect(fake.argsOf("checkTop")).toEqual([[2, D]]);
    // The link has done its work.
    expect(w.find('[data-action="check-top"]').exists()).toBe(false);

    radar.state.domain = "example.org";
    expect(radar.state.rescan).toBe(false);
    await click("rescan-domain");
    expect(radar.state.domain).toBe(D);
    expect(radar.state.rescan).toBe(true);
    // Showing the domain and ticking Rescan sends nothing.
    expect(fake.argsOf("findAndCheck")).toEqual([]);
    expect(fake.argsOf("checkHosts")).toEqual([]);
  });

  it("asks before more than 50 hosts are sent", async () => {
    const many = [
      rowOf("example.com", { stealer: 2, findings: [high()] }),
      ...Array.from({ length: 51 }, (_, i) =>
        rowOf(`h${i}.example.com`, { status: "FOUND", checkedAt: undefined }),
      ),
    ];
    const { w, fake } = await table(many, {
      jobs: { jobs: [job()], otherProjectJobs: 0 },
      meta: {
        line: { text: "", tryAgain: false, links: [] },
        footer: "",
        meta: {
          limits: { maxHosts: 100, hostsPerHour: 100, hostsLeft: 100 },
        } as never,
      },
    });
    await w.find('[data-action="check-top"]').trigger("click");
    await settle();
    expect(fake.argsOf("checkTop")).toEqual([]);
    expect(w.find("[data-confirm]").text()).toContain(
      "Send 51 host names to the Hirdman Radar server for a leak check?",
    );
    await w.find("[data-cancel]").trigger("click");
    await settle();
    expect(fake.argsOf("checkTop")).toEqual([]);
    expect(w.find("[data-confirm]").exists()).toBe(false);
    await w.find('[data-action="check-top"]').trigger("click");
    await w.find("[data-send]").trigger("click");
    await settle();
    expect(fake.argsOf("checkTop")).toEqual([[51, D]]);
  });

  it("a saved scan says nothing was checked and a fresh check is one click away", async () => {
    const { w, fake } = await table(scanned, {
      jobs: {
        jobs: [
          job({
            kind: "SAVED_SCAN",
            status:
              "Saved scan from 2026-11-26, nothing was checked now. 3 hosts, 1 with leaks.",
          }),
        ],
        otherProjectJobs: 0,
      },
    });
    expect(w.find("[data-done-text]").text()).toBe(
      "Saved scan from 2026-11-26, nothing was checked now. 3 hosts, 1 with leaks.",
    );
    // Showing the saved scan sent nothing, and nothing is pressed for the user.
    expect(fake.argsOf("findAndCheck")).toEqual([]);
    expect(w.find("[data-fresh]").text()).toBe("Fresh check");
    await w.find("[data-fresh]").trigger("click");
    await settle();
    expect(fake.argsOf("findAndCheck")).toEqual([[D, false]]);
  });

  it("the buttons that send are off without a project and say why", async () => {
    const { w, fake } = await table(scanned, {
      project: {
        private: false,
        loadFailed: false,
        savingFails: false,
        privateSaveFailed: false,
        switchLoadFailed: false,
      },
      jobs: {
        jobs: [
          job({
            kind: "SAVED_SCAN",
            status: "Saved scan, nothing was checked now.",
          }),
        ],
        otherProjectJobs: 0,
      },
    });
    const fresh = w.find<HTMLButtonElement>("[data-fresh]");
    expect(fresh.element.disabled).toBe(true);
    expect(fresh.attributes("title")).toBe(NO_PROJECT_HINT);
    await fresh.trigger("click");
    await settle();
    expect(fake.argsOf("findAndCheck")).toEqual([]);
  });

  it("the buttons that send are off in a Private project and say why", async () => {
    const saved = await table(scanned, {
      project: project({ private: true }),
      jobs: {
        jobs: [
          job({
            kind: "SAVED_SCAN",
            status: "Saved scan, nothing was checked now.",
          }),
        ],
        otherProjectJobs: 0,
      },
    });
    expect(
      saved.w.find<HTMLButtonElement>("[data-fresh]").element.disabled,
    ).toBe(true);
    expect(saved.w.find("[data-fresh]").attributes("title")).toBe(PRIVATE_HINT);
    await saved.w.find("[data-fresh]").trigger("click");
    await settle();
    expect(saved.fake.argsOf("findAndCheck")).toEqual([]);
    saved.w.unmount();
    const { w, fake } = await table(scanned, {
      project: project({ private: true }),
      jobs: { jobs: [job()], otherProjectJobs: 0 },
    });
    const check = w.find<HTMLButtonElement>('[data-action="check-top"]');
    const reason = PRIVATE_HINT;
    expect(check.element.disabled).toBe(true);
    expect(check.attributes("title")).toBe(reason);
    await check.trigger("click");
    await settle();
    expect(fake.argsOf("checkTop")).toEqual([]);
    // Showing the hosts sends nothing, so that link stays on.
    expect(
      w.find<HTMLButtonElement>('[data-action="show-login-leaks"]').element
        .disabled,
    ).toBe(false);
  });

  it("shows a finished job once, and Close hides it until the next one", async () => {
    const { w, fake, radar } = await table(scanned, {
      jobs: { jobs: [job()], otherProjectJobs: 0 },
    });
    expect(w.find("[data-done]").exists()).toBe(true);
    await w.find("[data-done-close]").trigger("click");
    expect(w.find("[data-done]").exists()).toBe(false);
    // The same job again changes nothing; a newer one shows.
    fake.emit("radar:jobs", { jobs: [job()], otherProjectJobs: 0 });
    await settle();
    expect(w.find("[data-done]").exists()).toBe(false);
    fake.emit("radar:jobs", {
      jobs: [job(), job({ id: 2 })],
      otherProjectJobs: 0,
    });
    await settle();
    expect(w.find("[data-done]").exists()).toBe(true);
    expect(radar.state.jobs.jobs).toHaveLength(2);
  });

  it("a saved scan's status is shown as text", async () => {
    const markup = "<img src=x>";
    const { w } = await table(scanned, {
      jobs: {
        jobs: [job({ kind: "SAVED_SCAN", status: markup })],
        otherProjectJobs: 0,
      },
    });
    expect(w.find("[data-done-text]").element.textContent).toBe(markup);
    expect(w.find("[data-done] img").exists()).toBe(false);
  });
});

describe("ResultsTable, the rest line and the scope hint", () => {
  const rows = (notChecked: number) => [
    rowOf("example.com", { stealer: 1, findings: [high()] }),
    ...Array.from({ length: notChecked }, (_, i) =>
      rowOf(`h${i}.example.com`, { status: "FOUND", checkedAt: undefined }),
    ),
  ];

  it("says how many subdomains are not checked yet and checks them", async () => {
    const { w, fake } = await table(rows(3));
    expect(w.find("[data-rest]").text()).toContain(
      "3 subdomains of example.com are not checked yet.",
    );
    expect(w.find("[data-check-rest]").text()).toBe("Check them");
    // With few hosts there is no most-important button: all of them go anyway.
    expect(w.find("[data-check-important]").exists()).toBe(false);
    await w.find("[data-check-rest]").trigger("click");
    await settle();
    expect(fake.argsOf("checkHosts")).toEqual([
      [["h0.example.com", "h1.example.com", "h2.example.com"], false],
    ]);
  });

  it("is one subdomain, singular", async () => {
    const { w } = await table(rows(1));
    expect(w.find("[data-rest]").text()).toContain(
      "1 subdomain of example.com is not checked yet.",
    );
  });

  it("offers the most important when the hour allows fewer than all", async () => {
    const { w, fake } = await table(rows(80), {
      meta: {
        line: { text: "", tryAgain: false, links: [] },
        footer: "",
        meta: {
          limits: { maxHosts: 20, hostsPerHour: 100, hostsLeft: 20 },
        } as never,
      },
    });
    expect(w.find("[data-check-important]").text()).toBe(
      "Check the 20 most important",
    );
    await w.find("[data-check-important]").trigger("click");
    await settle();
    expect(fake.argsOf("checkTop")).toEqual([[20, D]]);
    // More than 50 hosts need a question first.
    await w.find("[data-check-rest]").trigger("click");
    await settle();
    expect(fake.argsOf("checkHosts")).toEqual([]);
    expect(w.find("[data-confirm]").text()).toContain(
      "Check 80 subdomains of example.com that are not checked yet?",
    );
  });

  it("is not shown before the domain itself was checked", async () => {
    const { w } = await table([
      rowOf("example.com", { status: "FOUND", checkedAt: undefined }),
      rowOf("a.example.com", { status: "FOUND", checkedAt: undefined }),
    ]);
    expect(w.find("[data-rest]").exists()).toBe(false);
  });

  it("the buttons are off in a Private project and say why", async () => {
    const { w, fake } = await table(rows(3), {
      project: project({ private: true }),
    });
    const b = w.find<HTMLButtonElement>("[data-check-rest]");
    expect(b.element.disabled).toBe(true);
    expect(b.attributes("title")).toBe(PRIVATE_HINT);
    await b.trigger("click");
    expect(fake.argsOf("checkHosts")).toEqual([]);
  });

  it("names the leaks that Caido's scope leaves out, with a link to the settings", async () => {
    const out = [
      rowOf(
        "a.example.com",
        { stealer: 1, findings: [high()] },
        { inScope: false },
      ),
    ];
    const opts = {
      ...DEFAULT_OPTIONS,
      autoFindings: true,
      includeOutOfScope: false,
    };
    const { w, radar } = await table(out, {
      options: opts,
      project: project({ scopeId: "s1" }),
    });
    expect(w.find("[data-scope-hint]").text()).toContain(
      '1 host with leaks is out of Caido\'s scope, so it gets no findings. Add it to scope, or tick "Include out-of-scope hosts" in Hirdman Radar > Settings.',
    );
    await w.find("[data-scope-hint] button").trigger("click");
    expect(radar.state.view).toBe("settings");
    // On with Include out-of-scope hosts, the hint is gone.
    radar.state.options = { ...opts, includeOutOfScope: true };
    await settle();
    expect(w.find("[data-scope-hint]").exists()).toBe(false);
  });
});

describe("the splitter between the table and the details", () => {
  let tell: () => void = () => undefined;
  let height = 0;
  const had = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          tell = cb;
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => height,
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (had !== undefined)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", had);
    else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  });

  const basis = (w: VueWrapper): string[] =>
    w
      .findAll("[data-split] [data-pc-name='splitterpanel']")
      .map((p) => (p.element as HTMLElement).style.flexBasis);

  it("puts the table's scroll back when the page comes back, unless the user scrolled since", async () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      rowOf(`h${i}.example.com`),
    );
    const { w } = await table(rows);
    const el = w.find(".p-virtualscroller").element as HTMLElement;
    height = 800;
    tell();
    await settle();
    el.scrollTop = 120;
    el.scrollLeft = 50;
    el.dispatchEvent(new Event("scroll"));
    // Leaving the page: the detached scroller is zeroed.
    height = 0;
    tell();
    el.scrollTop = 0;
    el.scrollLeft = 0;
    el.dispatchEvent(new Event("scroll"));
    await settle();
    // Coming back.
    height = 800;
    tell();
    await settle();
    expect(el.scrollTop).toBe(120);
    expect(el.scrollLeft).toBe(50);
    // The user scrolls after returning: a later resize does not put the old position back.
    el.scrollTop = 300;
    el.dispatchEvent(new Event("scroll"));
    height = 900;
    tell();
    await settle();
    expect(el.scrollTop).toBe(300);
  });

  it("a scroll event that comes before the 0 height does not replace the saved position", async () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      rowOf(`h${i}.example.com`),
    );
    const { w } = await table(rows);
    const el = w.find(".p-virtualscroller").element as HTMLElement;
    height = 800;
    tell();
    await settle();
    el.scrollTop = 120;
    el.dispatchEvent(new Event("scroll"));
    // The browser zeroes the detached scroller and reports it before the observer does.
    height = 0;
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
    tell();
    await settle();
    height = 800;
    tell();
    await settle();
    expect(el.scrollTop).toBe(120);
  });

  it("a table made again starts at the top, not at the old position", async () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      rowOf(`h${i}.example.com`),
    );
    const { w, radar } = await table(rows);
    height = 800;
    tell();
    await settle();
    let el = w.find(".p-virtualscroller").element as HTMLElement;
    el.scrollTop = 400;
    el.dispatchEvent(new Event("scroll"));
    // The overview replaces the table, then the table comes back.
    radar.state.domain = undefined;
    await settle();
    radar.state.domain = D;
    await settle();
    el = w.find(".p-virtualscroller").element as HTMLElement;
    el.scrollTop = 0;
    height = 0;
    tell();
    await settle();
    height = 800;
    tell();
    await settle();
    expect(el.scrollTop).toBe(0);
  });

  it("moves the divider with the window until the user drags it, and then keeps it", async () => {
    const { w } = await table([rowOf("a.example.com")]);
    const el = w.find("[data-split]").element;
    height = 800;
    tell();
    await settle();
    // 280 px of 800 px for the details, the rest for the table.
    expect(basis(w)[1]).toContain("35%");
    // Leaving the page reports 0 and coming back a taller window: the same Splitter, a new share.
    height = 0;
    tell();
    await settle();
    height = 1000;
    tell();
    await settle();
    expect(w.find("[data-split]").element).toBe(el);
    expect(basis(w)[1]).toContain("28%");
    expect(basis(w)[0]).toContain("72%");
    // The notice opens and the box shrinks: still the table's share.
    height = 700;
    tell();
    await settle();
    expect(basis(w)[1]).toContain("40%");
    // The user drags: their position stays when the window changes.
    await w.findComponent({ name: "Splitter" }).vm.$emit("resizestart", {});
    const kept = basis(w);
    height = 1200;
    tell();
    await settle();
    expect(basis(w)).toEqual(kept);
    expect(w.find("[data-split]").element).toBe(el);
  });
});
