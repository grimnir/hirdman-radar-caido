/* eslint-disable compat/compat -- tests run in Node */
import { Classic } from "@caido/primevue";
import { mount } from "@vue/test-utils";
import {
  DEFAULT_OPTIONS,
  type Options,
  SETTING_LABELS,
  SETTINGS_DESCRIPTION,
} from "core";
import PrimeVue from "primevue/config";
import InputNumber from "primevue/inputnumber";
import { describe, expect, it } from "vitest";
import type { Component } from "vue";

import FooterLine from "../src/components/FooterLine.vue";
import { type Radar, useRadarState } from "../src/state/radar-state";
import RadarPage from "../src/views/RadarPage.vue";
import SettingsPage from "../src/views/SettingsPage.vue";

import { FakeSdk, project, settle, snapshot } from "./fakes/fake-sdk";

async function radarOf(fake: FakeSdk): Promise<Radar> {
  const radar = useRadarState(fake.sdk, () =>
    Date.parse("2026-11-30T12:00:00Z"),
  );
  await settle();
  return radar;
}

function show(component: Component, radar: Radar) {
  return mount(component, {
    props: { radar },
    global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
  });
}

describe("SettingsPage", () => {
  it("settings page shows every SETTING_LABELS entry with its info line", async () => {
    const radar = await radarOf(new FakeSdk());
    const w = show(SettingsPage, radar);
    const text = w.text();
    expect(text).toContain(SETTINGS_DESCRIPTION);
    const keys = Object.keys(DEFAULT_OPTIONS) as (keyof Options)[];
    expect(Object.keys(SETTING_LABELS)).toEqual(keys);
    const labels = w.findAll("[data-setting]");
    expect(labels.map((l) => l.attributes("data-setting"))).toEqual(keys);
    for (const k of keys) {
      const block = w.find(`[data-setting="${k}"]`);
      expect(block.find("label").text()).toBe(SETTING_LABELS[k].label);
      expect(block.find("[data-info]").text()).toBe(SETTING_LABELS[k].info);
    }
  });

  it("shows the values kept by the backend", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({
        options: {
          ...DEFAULT_OPTIONS,
          serverUrl: "http://127.0.0.1:9000",
          attempts: 7,
        },
      });
    const w = show(SettingsPage, await radarOf(fake));
    const url = w.find<HTMLInputElement>("#hr-setting-serverUrl");
    expect(url.element.value).toBe("http://127.0.0.1:9000");
    const attempts = w.find<HTMLInputElement>("#hr-setting-attempts");
    expect(attempts.element.value).toBe("7");
  });

  it("reads the settings again when the page opens, as another window may have changed them", async () => {
    const fake = new FakeSdk();
    const radar = await radarOf(fake);
    expect(radar.state.options.serverUrl).toBe(DEFAULT_OPTIONS.serverUrl);
    fake.handlers.getOptions = () => ({
      ...DEFAULT_OPTIONS,
      serverUrl: "http://127.0.0.1:9000",
    });
    const w = show(SettingsPage, radar);
    await settle();
    expect(fake.argsOf("getOptions")).toHaveLength(1);
    expect(
      w.find<HTMLInputElement>("#hr-setting-serverUrl").element.value,
    ).toBe("http://127.0.0.1:9000");
  });

  it("a ticked box saves only that setting", async () => {
    const fake = new FakeSdk();
    fake.handlers.setOptions = (o) => ({ ...DEFAULT_OPTIONS, ...o });
    const radar = await radarOf(fake);
    const w = show(SettingsPage, radar);
    await w.find("#hr-setting-watchTraffic").setValue(true);
    await settle();
    expect(fake.argsOf("setOptions")).toEqual([[{ watchTraffic: true }]]);
    expect(radar.state.options.watchTraffic).toBe(true);
  });

  it("a typed Server URL is saved when the field is left", async () => {
    const fake = new FakeSdk();
    fake.handlers.setOptions = (o) => ({ ...DEFAULT_OPTIONS, ...o });
    const w = show(SettingsPage, await radarOf(fake));
    const url = w.find("#hr-setting-serverUrl");
    await url.setValue("http://127.0.0.1:9000");
    await settle();
    expect(fake.argsOf("setOptions")).toEqual([
      [{ serverUrl: "http://127.0.0.1:9000" }],
    ]);
  });

  it("says before any save that the saved settings could not be read", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => snapshot({ settingsLoadFailed: true });
    const w = show(SettingsPage, await radarOf(fake));
    expect(w.find("[data-settings-load-failed]").text()).toBe(
      "The saved settings could not be read, so the defaults are shown. A setting changed here replaces its saved " +
        "value. Details are in Caido's plugin logs.",
    );
    const ok = show(SettingsPage, await radarOf(new FakeSdk()));
    expect(ok.find("[data-settings-load-failed]").exists()).toBe(false);
  });

  it("a refused save is told in a toast", async () => {
    const fake = new FakeSdk();
    fake.handlers.setOptions = () => Promise.reject(new Error("disk full"));
    const w = show(SettingsPage, await radarOf(fake));
    await w.find("#hr-setting-highlight").setValue(true);
    await settle();
    expect(fake.toasts).toEqual([
      {
        message: "The settings could not be saved: disk full",
        variant: "error",
      },
    ]);
  });

  it("after a refused save the page shows the settings the backend now uses", async () => {
    const fake = new FakeSdk();
    // The backend takes a change at once and only then writes it; the write fails.
    let inForce: Options = DEFAULT_OPTIONS;
    fake.handlers.setOptions = (o) => {
      inForce = { ...inForce, ...o };
      return Promise.reject(new Error("disk full"));
    };
    fake.handlers.getOptions = () => inForce;
    const radar = await radarOf(fake);
    const w = show(SettingsPage, radar);
    await settle();
    // One read when the page opens, one after the refused save.
    expect(fake.argsOf("getOptions")).toHaveLength(1);
    await w.find("#hr-setting-highlight").setValue(true);
    await settle();
    expect(fake.argsOf("getOptions")).toHaveLength(2);
    expect(radar.state.options.highlight).toBe(true);
    expect(
      (w.find("#hr-setting-highlight").element as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("the lowest severity is chosen from High, Medium and Low and saved as a level", async () => {
    const fake = new FakeSdk();
    fake.handlers.setOptions = (o) => ({ ...DEFAULT_OPTIONS, ...o });
    const radar = await radarOf(fake);
    const w = mount(SettingsPage, {
      props: { radar },
      attachTo: document.body,
      global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
    });
    await w
      .find('[data-setting="lowest"] [data-pc-name="select"]')
      .trigger("click");
    await settle();
    const options = Array.from(
      document.body.querySelectorAll('[data-pc-section="option"]'),
    );
    expect(options.map((o) => o.textContent?.trim())).toEqual([
      "High",
      "Medium",
      "Low",
    ]);
    (options[0] as HTMLElement).click();
    await settle();
    expect(fake.argsOf("setOptions")).toEqual([[{ lowest: "HIGH" }]]);
    expect(radar.state.options.lowest).toBe("HIGH");
    w.unmount();
  });

  it("attempts are saved as a number kept within 1 to 10", async () => {
    const fake = new FakeSdk();
    fake.handlers.setOptions = (o) => ({ ...DEFAULT_OPTIONS, ...o });
    const radar = await radarOf(fake);
    const w = show(SettingsPage, radar);
    const field = w.find<HTMLInputElement>("#hr-setting-attempts");
    field.element.value = "15";
    await field.trigger("blur");
    await settle();
    expect(fake.argsOf("setOptions")).toEqual([[{ attempts: 10 }]]);
    expect(w.find<HTMLInputElement>("#hr-setting-attempts").element.value).toBe(
      "10",
    );
  });

  it("an emptied attempts field shows the saved count again", async () => {
    const fake = new FakeSdk();
    const w = show(SettingsPage, await radarOf(fake));
    const field = w.find<HTMLInputElement>("#hr-setting-attempts");
    field.element.value = "";
    await field.trigger("blur");
    await settle();
    expect(fake.argsOf("setOptions")).toEqual([]);
    expect(w.find<HTMLInputElement>("#hr-setting-attempts").element.value).toBe(
      "5",
    );
  });

  it("a refused save can be made again with the same value", async () => {
    const fake = new FakeSdk();
    fake.handlers.setOptions = () => Promise.reject(new Error("disk full"));
    // The backend uses the typed value even though its write failed.
    let inForce: Options = DEFAULT_OPTIONS;
    fake.handlers.getOptions = () => inForce;
    const radar = await radarOf(fake);
    const w = show(SettingsPage, radar);
    inForce = { ...DEFAULT_OPTIONS, serverUrl: "http://127.0.0.1:9000" };
    const url = w.find<HTMLInputElement>("#hr-setting-serverUrl");
    url.element.value = "http://127.0.0.1:9000";
    await url.trigger("change");
    await settle();
    expect(radar.state.options.serverUrl).toBe("http://127.0.0.1:9000");
    // The shown value is now the one that failed to save: leaving the field again must save it again.
    await url.trigger("change");
    await settle();
    expect(fake.argsOf("setOptions")).toEqual([
      [{ serverUrl: "http://127.0.0.1:9000" }],
      [{ serverUrl: "http://127.0.0.1:9000" }],
    ]);
    // The attempts field takes the same way: the count that failed to save is sent again.
    const attempts = w.findComponent(InputNumber);
    attempts.vm.$emit("update:modelValue", DEFAULT_OPTIONS.attempts);
    await settle();
    expect(fake.argsOf("setOptions").at(-1)).toEqual([
      { attempts: DEFAULT_OPTIONS.attempts },
    ]);
  });
});

describe("FooterLine", () => {
  it("Private checkbox calls setPrivate", async () => {
    const fake = new FakeSdk();
    const radar = await radarOf(fake);
    const w = show(FooterLine, radar);
    const box = w.find("#hr-private");
    expect((box.element as HTMLInputElement).checked).toBe(false);
    await box.setValue(true);
    await settle();
    expect(fake.argsOf("setPrivate")).toEqual([[true]]);
  });

  it("a refused Private tick is told in a toast", async () => {
    const fake = new FakeSdk();
    fake.handlers.setPrivate = () => Promise.reject(new Error("read-only"));
    const w = show(FooterLine, await radarOf(fake));
    await w.find("#hr-private").setValue(true);
    await settle();
    expect(fake.toasts).toEqual([
      {
        message: "The Private project switch could not be saved: read-only",
        variant: "error",
      },
    ]);
  });

  it("after a refused tick the box shows the backend's switch again", async () => {
    const fake = new FakeSdk();
    // Without a project the backend refuses before it changes or sends anything.
    fake.handlers.setPrivate = () => Promise.reject(new Error("no project"));
    const radar = await radarOf(fake);
    const w = show(FooterLine, radar);
    await w.find("#hr-private").setValue(true);
    await settle();
    expect(fake.argsOf("snapshot")).toHaveLength(2);
    expect(radar.state.private).toBe(false);
    expect((w.find("#hr-private").element as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it("shows the server line, the footer note, the version and the Private tip", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({
        meta: {
          line: {
            text: "Free limits: up to 50 hosts per check and 300 per hour from your address.",
            tryAgain: false,
            links: [],
          },
          footer: "Counts only. Partial check.",
        },
        options: { ...DEFAULT_OPTIONS, serverUrl: "http://127.0.0.1:9000" },
      });
    const w = show(FooterLine, await radarOf(fake));
    expect(w.find("[data-server-line]").text()).toBe(
      "Free limits: up to 50 hosts per check and 300 per hour from your address.",
    );
    expect(w.find("[data-footer-note]").text()).toBe(
      "Counts only. Partial check.",
    );
    expect(w.find("[data-version]").text()).toBe("Hirdman Radar 0.3.0");
    expect(w.find("label[for=hr-private]").text()).toBe(
      "Private project: send nothing to the radar server",
    );
    expect(w.find("label[for=hr-private]").attributes("title")).toBe(
      "For engagements where host names must not leave Caido. While ticked, this project sends nothing to " +
        "127.0.0.1: no checks, no subdomain search, no traffic checks. Results already here stay. Other projects " +
        "are not affected.",
    );
  });

  it("server text shows as text", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({
        meta: {
          line: {
            text: "<img src=x> ![a](https://example.org/a.png)",
            tryAgain: false,
            links: [],
          },
          footer: "<b>bold</b>",
        },
      });
    const w = show(FooterLine, await radarOf(fake));
    expect(w.find("[data-server-line]").text()).toBe(
      "<img src=x> ![a](https://example.org/a.png)",
    );
    expect(w.find("[data-footer-note]").text()).toBe("<b>bold</b>");
    expect(w.find("img").exists()).toBe(false);
    expect(w.find("b").exists()).toBe(false);
  });

  it("an Open settings link of the server line opens the settings", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({
        meta: {
          line: {
            text: "Enter a Server URL in Hirdman Radar > Settings.",
            tryAgain: false,
            links: [{ label: "Open settings", action: "open-settings" }],
          },
          footer: "",
        },
      });
    const radar = await radarOf(fake);
    const w = show(FooterLine, radar);
    await w.find("[data-server-line-link]").trigger("click");
    expect(radar.state.view).toBe("settings");
  });

  it("shows each project problem", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () =>
      snapshot({
        project: project({
          loadFailed: true,
          savingFails: true,
          switchLoadFailed: true,
          privateSaveFailed: true,
        }),
      });
    const w = show(FooterLine, await radarOf(fake));
    expect(w.findAll("[data-project-note]").map((n) => n.text())).toEqual([
      "Saved results could not be loaded. Details are in Caido's plugin logs.",
      "Results are not being saved to the project",
      "The Private project switch could not be read, so this project sends nothing. Details are in Caido's plugin logs.",
      "The Private project switch could not be saved; after a reload of the plugin the saved value counts. " +
        "Details are in Caido's plugin logs.",
    ]);
    const clean = show(FooterLine, await radarOf(new FakeSdk()));
    expect(clean.findAll("[data-project-note]")).toHaveLength(0);
  });
});

describe("RadarPage", () => {
  it("shows the settings from the footer's Open settings and goes back", async () => {
    const radar = await radarOf(new FakeSdk());
    const w = show(RadarPage, radar);
    expect(w.findComponent(SettingsPage).exists()).toBe(false);
    await w.find("[data-open-settings]").trigger("click");
    expect(w.findComponent(SettingsPage).exists()).toBe(true);
    await w.find("[data-back]").trigger("click");
    expect(w.findComponent(SettingsPage).exists()).toBe(false);
  });

  it("says while the saved results load", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => new Promise(() => undefined);
    const w = show(RadarPage, await radarOf(fake));
    expect(w.text()).toContain("Loading saved results...");
  });
});
