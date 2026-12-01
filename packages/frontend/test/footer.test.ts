/* eslint-disable compat/compat -- tests run in Node */
import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import {
  ApiException,
  DEFAULT_OPTIONS,
  OFF_FOR_PROJECT,
  parseMeta,
  SERVER_LINE_UNEXPECTED,
  type ServerLine,
  serverLineFailed,
  serverLinePassed,
} from "core";
import PrimeVue from "primevue/config";
import type { MetaDto, ProjectDto } from "shared";
import { describe, expect, it } from "vitest";

import { META } from "../../core/test/api/samples";
import FooterLine from "../src/components/FooterLine.vue";
import { type Radar, useRadarState } from "../src/state/radar-state";
import { NO_PROJECT_HINT } from "../src/texts";

import { FakeSdk, project, settle, snapshot } from "./fakes/fake-sdk";

// Ports of the footer parts of Java ServerStatusTest and RadarTabTest. What the server line says, and when it offers
// Try again, is core's (core/test/view/server-status.test.ts); these check what the footer shows of it.

const LIMITS = serverLinePassed(parseMeta(JSON.parse(META)));

function meta(line: ServerLine): MetaDto {
  return { line, footer: "Counts only." };
}

async function footer(fake: FakeSdk): Promise<{
  radar: Radar;
  w: VueWrapper;
}> {
  const radar = useRadarState(fake.sdk, () =>
    Date.parse("2026-11-30T12:00:00Z"),
  );
  await settle();
  const w = mount(FooterLine, {
    props: { radar },
    global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
  });
  return { radar, w };
}

const NO_PROJECT_DTO: ProjectDto = {
  private: false,
  loadFailed: false,
  savingFails: false,
  privateSaveFailed: false,
  switchLoadFailed: false,
};

const tryAgain = (w: VueWrapper) => w.find("[data-try-again]");

describe("FooterLine, ServerStatusTest", () => {
  it("serverCheckShowsTheLimitsAndTheNote", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => snapshot({ meta: meta(LIMITS) });
    const { w } = await footer(fake);
    expect(w.find("[data-server-line]").text()).toBe(LIMITS.text);
    expect(tryAgain(w).exists()).toBe(false);
  });

  it("unreachableServerOffersTryAgain", async () => {
    const fake = new FakeSdk();
    const failed = serverLineFailed(
      ApiException.unreachable("refused"),
      "scan.hirdman.pro",
    );
    fake.handlers.snapshot = () => snapshot({ meta: meta(failed) });
    fake.handlers.checkServer = () => {
      fake.emit("radar:meta", meta(LIMITS));
    };
    const { w } = await footer(fake);
    expect(w.find("[data-server-line]").text()).toBe(failed.text);
    expect(tryAgain(w).exists()).toBe(true);
    expect(tryAgain(w).text()).toBe("Try again");
    // Before the line, so a long reason never pushes it out of sight.
    const row = w.find("[data-server-row]").element;
    expect(row.firstElementChild).toBe(tryAgain(w).element);
    await tryAgain(w).trigger("click");
    await settle();
    expect(fake.argsOf("checkServer")).toEqual([[]]);
    expect(w.find("[data-server-line]").text()).toBe(LIMITS.text);
    expect(tryAgain(w).exists()).toBe(false);
  });

  it("unexpectedServerErrorIsLoggedAndOffersTryAgain", async () => {
    // The logging is the backend's and core's; the footer offers Try again.
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({ meta: meta(SERVER_LINE_UNEXPECTED) });
    const { w } = await footer(fake);
    expect(w.find("[data-server-line]").text()).toBe(
      "Could not check the radar server: unexpected error. Details are in Caido's plugin logs.",
    );
    expect(tryAgain(w).exists()).toBe(true);
  });

  it("aProjectTurnedOffIsShownWithoutAsking", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({
        meta: meta(OFF_FOR_PROJECT),
        project: project({ private: true }),
      });
    const { w } = await footer(fake);
    expect(w.find("[data-server-line]").text()).toBe(OFF_FOR_PROJECT.text);
    // Trying again would give the same line.
    expect(tryAgain(w).exists()).toBe(false);
    expect(fake.argsOf("checkServer")).toEqual([]);
  });

  it("a refused Try again is told in a toast", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({ meta: meta(SERVER_LINE_UNEXPECTED) });
    fake.handlers.checkServer = () => Promise.reject(new Error("not wired"));
    const { w } = await footer(fake);
    await tryAgain(w).trigger("click");
    await settle();
    expect(fake.toasts).toEqual([
      {
        message: "Hirdman Radar could not ask the server again: not wired",
        variant: "error",
      },
    ]);
  });

  it("theServerLineKeepsItsFullTextInATip", async () => {
    const fake = new FakeSdk();
    const failed = serverLineFailed(
      ApiException.unreachable("refused"),
      "scan.hirdman.pro",
    );
    fake.handlers.snapshot = () => snapshot({ meta: meta(failed) });
    const { w } = await footer(fake);
    const label = w.find("[data-server-line]");
    expect(label.attributes("title")).toBe(label.text());
  });

  // not ported: tlsVerificationTurnedOffIsShown: see the TLS note in src/texts.ts.
});

describe("FooterLine, RadarTabTest", () => {
  it("theProjectSwitchIsInTheTabAndKeptInTheProject", async () => {
    const fake = new FakeSdk();
    // The backend as the page sees it: the switch, and the line that follows it.
    let off = false;
    const now = () =>
      snapshot({
        project: project({ private: off }),
        meta: meta(off ? OFF_FOR_PROJECT : LIMITS),
      });
    fake.handlers.setPrivate = (on) => {
      off = on;
      fake.emit("radar:project", now().project);
      fake.emit("radar:meta", now().meta);
    };
    fake.handlers.snapshot = now;
    const { w } = await footer(fake);
    expect(w.find("label[for=hr-private]").text()).toBe(
      "Private project: send nothing to the radar server",
    );
    // not ported: html.disable on the Private box, its help and the version label (Swing renders HTML in labels; the
    // page binds text, never markup: no-v-html.test.ts).
    expect(w.find("[data-private-help]").text()).toBe("(?)");
    const tip =
      "For engagements where host names must not leave Caido. While ticked, this project sends nothing to " +
      "scan.hirdman.pro: no checks, no subdomain search, no traffic checks. Results already here stay. " +
      "Other projects are not affected.";
    expect(w.find("label[for=hr-private]").attributes("title")).toBe(tip);
    expect(w.find("[data-private-help]").attributes("title")).toBe(tip);
    const box = () => w.find<HTMLInputElement>("#hr-private").element;
    expect(box().checked).toBe(false);
    // The switch is kept in the project by the backend (wiring tests); the box asks for it.
    await w.find("#hr-private").setValue(true);
    await settle();
    expect(fake.argsOf("setPrivate")).toEqual([[true]]);
    expect(box().checked).toBe(true);
    expect(w.find("[data-server-line]").text()).toBe(OFF_FOR_PROJECT.text);
    await w.find("#hr-private").setValue(false);
    await settle();
    expect(fake.argsOf("setPrivate")).toEqual([[true], [false]]);
    expect(box().checked).toBe(false);
    // The page itself never asks /meta: unticked, the backend asks again.
    expect(fake.calls.map((c) => c.method)).not.toContain("checkServer");
  });

  it("theTabsBoxFollowsTheSwitchWhenTheMenuBarTicksIt", async () => {
    const fake = new FakeSdk();
    let off = false;
    fake.handlers.snapshot = () =>
      snapshot({
        project: project({ private: off }),
        meta: meta(off ? OFF_FOR_PROJECT : LIMITS),
      });
    const { w } = await footer(fake);
    const box = () => w.find<HTMLInputElement>("#hr-private").element;
    // Another part of Caido ticks it (a command): the backend tells the page.
    off = true;
    fake.emit("radar:project", project({ private: true }));
    fake.emit("radar:meta", meta(OFF_FOR_PROJECT));
    await settle();
    expect(box().checked).toBe(true);
    expect(w.find("[data-server-line]").text()).toBe(OFF_FOR_PROJECT.text);
    off = false;
    fake.emit("radar:project", project({ private: false }));
    fake.emit("radar:meta", meta(LIMITS));
    await settle();
    expect(box().checked).toBe(false);
    // not ported: "unticked, the server is asked again" (asked + 1): the backend asks /meta, not the page, and its
    // wiring tests count the calls; the page here sends no checkServer.
    expect(fake.calls.map((c) => c.method)).not.toContain("checkServer");
  });

  it("the Private box is off, with the reason, while Caido has no project", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => snapshot({ project: NO_PROJECT_DTO });
    const { w } = await footer(fake);
    const box = w.find<HTMLInputElement>("#hr-private");
    expect(box.element.disabled).toBe(true);
    expect(w.find("label[for=hr-private]").attributes("title")).toBe(
      NO_PROJECT_HINT,
    );
    expect(w.find(`[title="${NO_PROJECT_HINT}"]`).exists()).toBe(true);
  });

  it("thePrivateTipNamesTheServerOfTheServerUrl", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({
        options: { ...DEFAULT_OPTIONS, serverUrl: "https://radar.example.org" },
      });
    const { radar, w } = await footer(fake);
    expect(w.find("label[for=hr-private]").attributes("title")).toContain(
      "sends nothing to radar.example.org: no checks",
    );
    radar.state.options = { ...DEFAULT_OPTIONS, serverUrl: "http://bad" };
    await settle();
    expect(w.find("[data-private-help]").attributes("title")).toContain(
      "sends nothing to the radar server: no checks",
    );
  });

  it("aProjectSavedAsOffOpensWithTheSwitchTicked", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({ project: project({ private: true }) });
    const { w } = await footer(fake);
    expect(w.find<HTMLInputElement>("#hr-private").element.checked).toBe(true);
  });

  it("theFooterShowsThePluginVersionBesideTheSiteLink", async () => {
    const { w } = await footer(new FakeSdk());
    const version = w.find("[data-version]");
    expect(version.text()).toBe("Hirdman Radar 0.3.0");
    expect(version.attributes("title")).toBe(
      "Plugin version. Right-click to copy diagnostics for a problem report.",
    );
    const link = w.find("a");
    expect(link.text()).toBe("hirdman.pro");
    expect(link.element.parentElement).toBe(version.element.parentElement);
    // The Open settings link sits beside the version label too (footerSettings, RadarTabTest).
    expect(w.find("[data-open-settings]").element.parentElement).toBe(
      version.element.parentElement,
    );
    // not ported: the smaller font of the version label: a Swing font size.
  });

  it("the Private box waits for the opened project's snapshot", async () => {
    const fake = new FakeSdk();
    const { w } = await footer(fake);
    expect(w.find("#hr-private").attributes("disabled")).toBeUndefined();
    fake.handlers.snapshot = () => new Promise(() => undefined);
    fake.changeProject("22222222-2222-4222-8222-222222222222");
    await settle();
    expect(w.find("#hr-private").attributes("disabled")).toBeDefined();
  });
});

describe("FooterLine version menu", () => {
  it("takes the keyboard when it opens, so Escape closes it", async () => {
    const fake = new FakeSdk();
    const radar = useRadarState(fake.sdk, () =>
      Date.parse("2026-11-30T12:00:00Z"),
    );
    await settle();
    const w = mount(FooterLine, {
      props: { radar },
      attachTo: document.body,
      global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
    });
    await w.find("[data-version]").trigger("contextmenu");
    await settle();
    const overlay = w.find("[data-version-menu]");
    expect(overlay.exists()).toBe(true);
    expect(document.activeElement).toBe(overlay.element);
    await overlay.trigger("keydown", { key: "Escape" });
    expect(w.find("[data-version-menu]").exists()).toBe(false);
    w.unmount();
  });
});
