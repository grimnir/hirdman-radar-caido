/* eslint-disable compat/compat -- tests run in Node */
import { Classic } from "@caido/primevue";
import { mount, type VueWrapper } from "@vue/test-utils";
import PrimeVue from "primevue/config";
import { describe, expect, it } from "vitest";

import { type Radar, useRadarState } from "../src/state/radar-state";
import RadarPage from "../src/views/RadarPage.vue";

import { FakeSdk, settle, snapshot } from "./fakes/fake-sdk";

// Ports of the first-run notice cases of Java RadarTabTest.

async function page(fake: FakeSdk): Promise<{
  radar: Radar;
  w: VueWrapper;
}> {
  const radar = useRadarState(fake.sdk, () =>
    Date.parse("2026-11-30T12:00:00Z"),
  );
  await settle();
  const w = mount(RadarPage, {
    props: { radar },
    global: { plugins: [[PrimeVue, { unstyled: true, pt: Classic }]] },
  });
  return { radar, w };
}

describe("first-run notice", () => {
  it("theNoticeSaysWhatIsSentUntilGotIt", async () => {
    const fake = new FakeSdk();
    const { w } = await page(fake);
    expect(w.find("[data-notice]").exists()).toBe(true);
    expect(w.findAll("[data-notice-line]").map((l) => l.text())).toEqual([
      "Hirdman Radar sends the domains and host names you pick to the radar server and gets back counts only. " +
        "Requests, responses, cookies and paths from your project stay in Caido.",
      "New in-scope hosts from traffic are sent only if you turn that on in Hirdman Radar > Settings.",
      'For a project whose host names must not leave Caido, tick "Private project" at the bottom of this page.',
    ]);
    await w.find("[data-got-it]").trigger("click");
    await settle();
    expect(w.find("[data-notice]").exists()).toBe(false);
    expect(fake.argsOf("dismissNotice")).toEqual([[]]);

    // A page opened again reads the dismissal from the backend.
    const again = new FakeSdk();
    again.handlers.snapshot = () => snapshot({ noticeSeen: true });
    const reopened = await page(again);
    expect(reopened.w.find("[data-notice]").exists()).toBe(false);
  });

  it("openSettingsLinksSitNextToTheTextsThatNameTheSettingsPath", async () => {
    // The notice's part; the out-of-scope hint comes with the results table (Task 23).
    const { radar, w } = await page(new FakeSdk());
    const link = w.find("[data-notice-settings]");
    expect(link.text()).toBe("Open settings");
    expect(link.element.parentElement).toBe(
      w.find("[data-got-it]").element.parentElement,
    );
    await link.trigger("click");
    expect(radar.state.view).toBe("settings");
  });

  it("the notice is not shown before the backend said whether it was dismissed", async () => {
    const fake = new FakeSdk();
    fake.handlers.snapshot = () => new Promise(() => undefined);
    const { w } = await page(fake);
    expect(w.find("[data-notice]").exists()).toBe(false);
  });

  it("a dismissal that cannot be saved is told in a toast and the notice stays away for now", async () => {
    const fake = new FakeSdk();
    fake.handlers.dismissNotice = () => Promise.reject(new Error("disk full"));
    const { w } = await page(fake);
    await w.find("[data-got-it]").trigger("click");
    await settle();
    expect(w.find("[data-notice]").exists()).toBe(false);
    expect(fake.toasts).toEqual([
      {
        message: "The notice could not be dismissed for good: disk full",
        variant: "error",
      },
    ]);
  });
});
