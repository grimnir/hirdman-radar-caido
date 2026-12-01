/* eslint-disable compat/compat -- tests run in Node */
import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import {
  DETAILS_NONE,
  detailsText,
  finding,
  hostResult,
  type HostResultInput,
  type LoginPage,
  type RowView,
  rowView,
} from "core";
import PrimeVue from "primevue/config";
import type { LoginExchange, RowDto } from "shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DetailsPane from "../src/components/DetailsPane.vue";
import LoginPane from "../src/components/LoginPane.vue";
import { useRadarState } from "../src/state/radar-state";
import RadarPage from "../src/views/RadarPage.vue";

import { FakeSdk, project, settle, snapshot } from "./fakes/fake-sdk";
import { fakeLayout } from "./fakes/layout";

const AT = Date.parse("2026-11-17T14:02:33Z");
const NOW = AT + 5 * 60_000;
const D = "example.com";
const LOGIN: LoginPage = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote/login",
};

function rowOf(host: string, over: Partial<HostResultInput> = {}): RowDto {
  return {
    result: hostResult({
      host,
      domain: D,
      status: "CHECKED",
      checkedAt: AT,
      ...over,
    }),
    marks: {},
  };
}

const viewOf = (r: RowDto): RowView => rowView(r.result, r.marks, NOW, false);

const plugins = [[PrimeVue, { unstyled: true, pt: Classic }]] as never;

async function radarOf(rows: RowDto[], over = {}) {
  const fake = new FakeSdk();
  fake.handlers.snapshot = () => snapshot({ rows, ...over });
  const radar = useRadarState(fake.sdk, () => NOW);
  await settle();
  return { fake, radar };
}

const text = (w: VueWrapper): string =>
  w.find<HTMLTextAreaElement>("[data-details]").element.value;

beforeEach(() => fakeLayout());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("DetailsPane", () => {
  async function pane(rows: RowDto[], selected: RowDto[]) {
    const { fake, radar } = await radarOf(rows);
    const w = mount(DetailsPane, {
      props: { radar, rows: selected.map(viewOf), now: () => NOW },
      attachTo: document.body,
      global: { plugins },
    });
    await settle();
    return { fake, radar, w };
  }

  it("says what to do until one host is selected", async () => {
    const a = rowOf("a.example.com");
    const { w } = await pane([a, rowOf("b.example.com")], []);
    expect(text(w)).toBe(DETAILS_NONE);
    await w.setProps({ rows: [viewOf(a), viewOf(rowOf("b.example.com"))] });
    expect(text(w)).toBe(
      "2 hosts selected. Select one host to see its details.",
    );
  });

  it("the details are copyable plain text of core's detailsText", async () => {
    const a = rowOf("a.example.com", { stealer: 3, replayed: true });
    const { w } = await pane([a], [a]);
    const area = w.find<HTMLTextAreaElement>("[data-details]");
    expect(area.element.value).toBe(detailsText(a.result, NOW));
    // Copyable, not editable.
    expect(area.attributes("readonly")).toBeDefined();
  });

  it("server text in the details shows as text", async () => {
    const markup = "<img src=x onerror=alert(1)>";
    const a = rowOf("a.example.com", {
      stealer: 1,
      findings: [
        finding({
          kind: "k",
          severity: "high",
          confidence: "tentative",
          name: "<b>Leak</b>",
          detail: markup,
          background: "",
          remediation: "<script>alert(1)</script>",
          review: undefined,
        }),
      ],
    });
    const { w } = await pane([a], [a]);
    // The details are text in a text area; nothing of the server's markup becomes an element.
    expect(text(w)).toContain("Leak");
    expect(w.element.querySelectorAll("img, b, script")).toHaveLength(0);
    expect(document.body.querySelector("img")).toBeNull();
    expect(w.find("[data-details]").element.children).toHaveLength(0);
  });

  it("theSameRowAgainKeepsTheTextAndTheSelectionAsTimePasses", async () => {
    let now = NOW;
    const a = rowOf("vpn.example.com", { stealer: 3, replayed: true });
    const { radar } = await radarOf([a]);
    const w = mount(DetailsPane, {
      props: { radar, rows: [viewOf(a)], now: () => now },
      attachTo: document.body,
      global: { plugins },
    });
    await settle();
    const shown = text(w);
    expect(shown).toContain("Checked 5 min ago");
    const area = w.find<HTMLTextAreaElement>("[data-details]").element;
    area.setSelectionRange(0, 15);
    now = AT + 9 * 60_000;
    await w.setProps({ rows: [viewOf(a)] });
    expect(text(w)).toBe(shown);
    expect([area.selectionStart, area.selectionEnd]).toEqual([0, 15]);
  });

  it("aChangedRowGetsTheNewTextWithTheTimeNow", async () => {
    let now = NOW;
    const { radar, fake } = await radarOf([
      rowOf("vpn.example.com", { stealer: 3, replayed: true }),
    ]);
    const first = viewOf(
      rowOf("vpn.example.com", { stealer: 3, replayed: true }),
    );
    const w = mount(DetailsPane, {
      props: { radar, rows: [first], now: () => now },
      attachTo: document.body,
      global: { plugins },
    });
    await settle();
    now = AT + 9 * 60_000;
    const changed = rowOf("vpn.example.com", { stealer: 4, replayed: true });
    fake.emit("radar:rows", {
      projectId: radar.state.project.projectId ?? "",
      rows: [changed],
      removed: [],
    });
    await settle();
    expect(text(w)).toContain("Infostealer: 4.");
    expect(text(w)).toContain("Checked 9 min ago");
  });

  it("another host puts the caret back at the top", async () => {
    const a = rowOf("a.example.com", { stealer: 3 });
    const b = rowOf("b.example.com", { stealer: 4 });
    const { w } = await pane([a, b], [a]);
    const area = w.find<HTMLTextAreaElement>("[data-details]").element;
    area.setSelectionRange(20, 20);
    await w.setProps({ rows: [viewOf(b)] });
    await settle();
    expect(area.selectionStart).toBe(0);
  });

  it("Escape in the details asks for the table", async () => {
    const a = rowOf("a.example.com");
    const { w } = await pane([a], [a]);
    await w.find("[data-details]").trigger("keydown", { key: "Escape" });
    expect(w.emitted("table")).toHaveLength(1);
  });
});

describe("LoginPane", () => {
  const exchange: LoginExchange = {
    page: LOGIN,
    request: "GET /remote/login HTTP/1.1\r\nHost: a.example.com\r\n\r\n",
    response: "HTTP/1.1 200 OK\r\n\r\n<input type=PASSWORD> and password",
  };

  function login(
    row: RowDto | undefined,
    answer: (host: string) => LoginExchange | undefined = () => exchange,
  ) {
    vi.useFakeTimers();
    const fake = new FakeSdk();
    fake.handlers.loginExchange = answer;
    const radar = useRadarState(fake.sdk, () => NOW);
    const w = mount(LoginPane, {
      props: { radar, row: row === undefined ? undefined : viewOf(row) },
      attachTo: document.body,
      global: { plugins },
    });
    return { fake, radar, w };
  }
  const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const withLogin = (host: string, path = LOGIN.path) =>
    rowOf(host, { login: { ...LOGIN, path } });
  const message = (w: VueWrapper): string =>
    w.find("[data-login-message]").text();

  it("aRowWithoutALoginPageOrNoRowLooksNothingUp", async () => {
    const none = login(undefined);
    expect(message(none.w)).toBe("Select a host to see its login page.");
    none.w.unmount();
    const plain = login(rowOf("a.example.com"));
    await flush(1000);
    expect(message(plain.w)).toBe("No login page was seen for this host.");
    expect(plain.fake.argsOf("loginExchange")).toEqual([]);
  });

  it("a loginExchange answer that arrives as null (undefined over the RPC) is no exchange", async () => {
    const { w } = login(withLogin("a.example.com"), () => null as never);
    await flush(1000);
    expect(w.find("[data-login-request]").exists()).toBe(false);
    expect(message(w)).toContain("Caido holds no stored request");
  });

  it("theLookupWaitsForTheDebounceAndShowsTheRequestAndTheResponse", async () => {
    const { w, fake } = login(withLogin("a.example.com"));
    expect(message(w)).toBe(
      "Looking for the login page among Caido's requests...",
    );
    await flush(299);
    expect(fake.argsOf("loginExchange")).toEqual([]);
    await flush(1);
    expect(fake.argsOf("loginExchange")).toEqual([["a.example.com"]]);
    expect(w.find("[data-login-message]").exists()).toBe(false);
    expect(w.find("[data-login-request]").text()).toContain(
      "GET /remote/login HTTP/1.1",
    );
    expect(w.find("[data-login-response]").text()).toContain("HTTP/1.1 200 OK");
  });

  it("the response is searched for password, whatever its case, and nothing is editable", async () => {
    const { w } = login(withLogin("a.example.com"));
    await flush(300);
    expect(w.find<HTMLInputElement>("[data-login-search]").element.value).toBe(
      "password",
    );
    const hits = w.findAll("[data-login-hit]").map((h) => h.text());
    expect(hits).toEqual(["PASSWORD", "password"]);
    expect(w.find("[data-login-matches]").text()).toBe("2");
    await w.find("[data-login-search]").setValue("200");
    expect(w.findAll("[data-login-hit]").map((h) => h.text())).toEqual(["200"]);
    // Request and response are read-only text, not fields.
    expect(w.find("[data-login-request]").element.tagName).toBe("PRE");
    expect(w.find("[data-login-response]").element.tagName).toBe("PRE");
  });

  it("server text in a stored page shows as text", async () => {
    const markup = "<img src=x onerror=alert(1)>";
    const { w } = login(withLogin("a.example.com"), () => ({
      page: LOGIN,
      request: `GET / HTTP/1.1\r\nX: ${markup}`,
      response: `HTTP/1.1 200 OK\r\n\r\n${markup} password`,
    }));
    await flush(300);
    expect(w.find("[data-login-request]").text()).toContain(markup);
    expect(w.find("[data-login-response]").text()).toContain(markup);
    expect(w.element.querySelectorAll("img")).toHaveLength(0);
  });

  it("a request without a stored response says so", async () => {
    const { w } = login(withLogin("a.example.com"), () => ({
      page: LOGIN,
      request: "GET / HTTP/1.1",
    }));
    await flush(300);
    expect(w.find("[data-login-no-response]").text()).toBe(
      "No response is stored for this request.",
    );
  });

  it("aQuickRunOfSelectionsLooksUpOnlyTheLastRow", async () => {
    const { w, fake } = login(withLogin("a.example.com"));
    await w.setProps({ row: viewOf(withLogin("b.example.com")) });
    await w.setProps({ row: viewOf(withLogin("c.example.com")) });
    await flush(300);
    expect(fake.argsOf("loginExchange")).toEqual([["c.example.com"]]);
  });

  it("anAnswerForARowThatIsNoLongerSelectedIsDropped", async () => {
    let release: (e: LoginExchange | undefined) => void = () => undefined;
    const { w, fake } = login(withLogin("a.example.com"), () => {
      throw new Error("not used");
    });
    fake.handlers.loginExchange = () =>
      new Promise<LoginExchange | undefined>((r) => {
        release = r;
      });
    await flush(300);
    await w.setProps({ row: viewOf(withLogin("b.example.com")) });
    release(exchange);
    await flush(0);
    expect(w.find("[data-login-request]").exists()).toBe(false);
    expect(message(w)).toBe(
      "Looking for the login page among Caido's requests...",
    );
  });

  it("theSameRowShownAgainDoesNotStartAnotherLookup", async () => {
    const { w, fake } = login(withLogin("a.example.com"));
    await flush(300);
    await w.setProps({ row: viewOf(withLogin("a.example.com")) });
    await flush(1000);
    expect(fake.argsOf("loginExchange")).toEqual([["a.example.com"]]);
  });

  it("aFoundPageAndANotFoundAnswerAreBothCached", async () => {
    const { w, fake } = login(withLogin("a.example.com"), (h) =>
      h === "a.example.com" ? exchange : undefined,
    );
    await flush(300);
    await w.setProps({ row: viewOf(withLogin("none.example.com")) });
    await flush(300);
    expect(message(w)).toBe(
      "Caido holds no stored request and response for this login page. Nothing is sent to the host; browse to the page through Caido, then press Look again.",
    );
    await w.setProps({ row: viewOf(withLogin("a.example.com")) });
    // From the cache at once, with no wait for the debounce.
    await flush(0);
    expect(w.find("[data-login-request]").exists()).toBe(true);
    await w.setProps({ row: viewOf(withLogin("none.example.com")) });
    await flush(0);
    expect(message(w)).toContain("Caido holds no stored request");
    expect(fake.argsOf("loginExchange")).toEqual([
      ["a.example.com"],
      ["none.example.com"],
    ]);
  });

  it("theCacheHoldsTwoHundredHostsAndDropsTheLeastRecentlyUsed", async () => {
    const { w, fake } = login(withLogin("h0.example.com"));
    await flush(300);
    for (let i = 1; i < 200; i++) {
      await w.setProps({ row: viewOf(withLogin(`h${i}.example.com`)) });
      await flush(300);
    }
    // h0 is used again, so h1 is the oldest.
    await w.setProps({ row: viewOf(withLogin("h0.example.com")) });
    await w.setProps({ row: viewOf(withLogin("extra.example.com")) });
    await flush(300);
    const asked = fake.argsOf("loginExchange").length;
    await w.setProps({ row: viewOf(withLogin("h0.example.com")) });
    await flush(300);
    expect(fake.argsOf("loginExchange")).toHaveLength(asked);
    await w.setProps({ row: viewOf(withLogin("h1.example.com")) });
    await flush(300);
    expect(fake.argsOf("loginExchange")).toHaveLength(asked + 1);
  });

  it("aDifferentLoginPageOfTheSameHostIsAnotherEntry", async () => {
    const { w, fake } = login(withLogin("a.example.com", "/remote/login"));
    await flush(300);
    await w.setProps({ row: viewOf(withLogin("a.example.com", "/other")) });
    await flush(300);
    expect(fake.argsOf("loginExchange")).toHaveLength(2);
  });

  it("lookAgainForgetsTheEntryAndAsksAgain", async () => {
    const answer: { found: LoginExchange | undefined } = { found: undefined };
    const { w, fake } = login(withLogin("a.example.com"), () => answer.found);
    await flush(300);
    expect(message(w)).toContain("Caido holds no stored request");
    answer.found = exchange;
    await w.find("[data-look-again]").trigger("click");
    await flush(300);
    expect(w.find("[data-login-request]").exists()).toBe(true);
    expect(fake.argsOf("loginExchange")).toEqual([
      ["a.example.com"],
      ["a.example.com"],
    ]);
  });

  it("aFailingLookupSaysSoAndIsNotCached", async () => {
    const { w, fake } = login(withLogin("a.example.com"), () => {
      throw new Error("Caido is closing");
    });
    await flush(300);
    expect(message(w)).toBe(
      "The login page could not be looked up. Press Look again to try once more.",
    );
    // A refresh of the table shows the same row again: no new lookup.
    await w.setProps({ row: viewOf(withLogin("a.example.com")) });
    await flush(1000);
    expect(fake.argsOf("loginExchange")).toHaveLength(1);
    // Look again tries once more, and so does coming back from another host.
    await w.find("[data-look-again]").trigger("click");
    await flush(300);
    expect(fake.argsOf("loginExchange")).toHaveLength(2);
    await w.setProps({ row: viewOf(withLogin("b.example.com")) });
    await w.setProps({ row: viewOf(withLogin("a.example.com")) });
    await flush(300);
    expect(fake.argsOf("loginExchange")).toHaveLength(3);
  });

  it("closingStopsTheTimerAndIgnoresLateAnswers", async () => {
    const { w, fake } = login(withLogin("a.example.com"));
    w.unmount();
    await flush(1000);
    expect(fake.argsOf("loginExchange")).toEqual([]);
  });

  it("the tab has a Look again button, off without a login page", () => {
    const none = login(rowOf("a.example.com"));
    expect(
      none.w.find<HTMLButtonElement>("[data-look-again]").element.disabled,
    ).toBe(true);
    none.w.unmount();
    const some = login(withLogin("a.example.com"));
    expect(
      some.w.find<HTMLButtonElement>("[data-look-again]").element.disabled,
    ).toBe(false);
    expect(some.w.find("[data-look-again]").text()).toBe("Look again");
  });
});

describe("DetailsPane, the Login page tab", () => {
  it("theLoginPageIsLookedUpOnlyWhileItsTabIsOpenAndForOneHost", async () => {
    vi.useFakeTimers();
    const a = rowOf("a.example.com", { login: LOGIN });
    const b = rowOf("b.example.com", { login: LOGIN });
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => snapshot({ rows: [a, b] });
    fake.handlers.loginExchange = () => ({ page: LOGIN, request: "GET /" });
    const radar = useRadarState(fake.sdk, () => NOW);
    await vi.advanceTimersByTimeAsync(10);
    const w = mount(DetailsPane, {
      props: { radar, rows: [viewOf(a)] },
      attachTo: document.body,
      global: { plugins },
    });
    await vi.advanceTimersByTimeAsync(1000);
    // The Details tab is open: nothing is asked.
    expect(fake.argsOf("loginExchange")).toEqual([]);
    const tabs = w.findAll("[role=tab]");
    expect(tabs.map((t) => t.text())).toEqual(["Details", "Login page"]);
    await tabs[1]?.trigger("click");
    await vi.advanceTimersByTimeAsync(300);
    expect(fake.argsOf("loginExchange")).toEqual([["a.example.com"]]);
    // Two hosts selected: no lookup, and the tab says to select one.
    await w.setProps({ rows: [viewOf(a), viewOf(b)] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.argsOf("loginExchange")).toHaveLength(1);
    expect(w.find("[data-login-message]").text()).toBe(
      "Select a host to see its login page.",
    );
  });
});

describe("RadarPage, the table and the details together", () => {
  async function page(rows: RowDto[], over = {}) {
    const { fake, radar } = await radarOf(rows, over);
    radar.state.domain = D;
    radar.state.noticeSeen = true;
    const w = mount(RadarPage, {
      props: { radar },
      attachTo: document.body,
      global: { plugins },
    });
    await settle();
    return { fake, radar, w };
  }

  it("the details follow the selected row", async () => {
    const { w } = await page([
      rowOf("a.example.com", { stealer: 3 }),
      rowOf("b.example.com"),
    ]);
    expect(text(w)).toBe(DETAILS_NONE);
    await w.find("tbody tr[role=row]").trigger("click");
    await settle();
    expect(text(w)).toContain("a.example.com");
  });

  it("the table and the details sit in two panels of a draggable splitter, the table first", async () => {
    const { w } = await page([rowOf("a.example.com")]);
    const panels = w.findAll("[data-split] [data-pc-name='splitterpanel']");
    expect(panels).toHaveLength(2);
    expect(panels[0]?.find("[data-table]").exists()).toBe(true);
    expect(panels[1]?.find("[data-details]").exists()).toBe(true);
    expect(w.find("[data-split] [data-pc-section='gutter']").exists()).toBe(
      true,
    );
    // The handle the keyboard reaches has a name.
    expect(
      w
        .find("[data-split] [data-pc-section='gutterhandle']")
        .attributes("aria-label"),
    ).toBe("Resize the table and details");
  });

  it("Enter in the table moves the keyboard to the details, and Escape back", async () => {
    const { w } = await page([rowOf("a.example.com", { stealer: 3 })]);
    await w.find("tbody tr[role=row]").trigger("click");
    await settle();
    await w.find("[data-table]").trigger("keydown", { key: "Enter" });
    await settle();
    expect(document.activeElement).toBe(w.find("[data-details]").element);
    await w.find("[data-details]").trigger("keydown", { key: "Escape" });
    await settle();
    expect(document.activeElement).toBe(w.find("[data-table]").element);
  });

  it("shows what the project could not read or save beside the table", async () => {
    const { w } = await page([rowOf("a.example.com")], {
      project: project({
        loadFailed: true,
        savingFails: true,
        switchLoadFailed: true,
        privateSaveFailed: true,
      }),
    });
    const notes = w.findAll("[data-project-note]").map((n) => n.text());
    expect(notes).toHaveLength(4);
    expect(notes[0]).toBe(
      "Saved results could not be loaded. Details are in Caido's plugin logs.",
    );
    expect(notes[1]).toBe("Results are not being saved to the project");
    // The table still shows this session's rows.
    expect(w.find('[data-col="Host"]').text()).toBe("a.example.com");
  });
});
