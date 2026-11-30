import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import type { Component } from "vue";

import { init } from "../src/index";

import { FakeSdk, settle } from "./fakes/fake-sdk";

describe("init", () => {
  it("registers the page, its sidebar item and the settings in Caido's Settings", async () => {
    const fake = new FakeSdk();
    init(fake.sdk);
    await settle();
    expect([...fake.pages.keys()]).toEqual(["/hirdman-radar"]);
    expect(fake.pages.get("/hirdman-radar")?.id).toBe("plugin--hirdman-radar");
    expect(fake.sidebar).toEqual([
      { name: "Hirdman Radar", path: "/hirdman-radar" },
    ]);
    expect(fake.settingsSlots.map((x) => x.slot)).toEqual(["plugins-section"]);
    expect(fake.settingsSlots[0]?.content).toMatchObject({
      type: "Custom",
      name: "Hirdman Radar",
    });
    expect(fake.argsOf("snapshot")).toHaveLength(1);
  });

  it("the page shows the footer once the snapshot is in", async () => {
    const fake = new FakeSdk();
    init(fake.sdk);
    await settle();
    const body = fake.pages.get("/hirdman-radar");
    expect(body?.textContent).toContain("Hirdman Radar 0.3.0");
    expect(body?.textContent).toContain(
      "Private project: send nothing to the radar server",
    );
  });

  it("the settings slot mounts its own settings app and unmounts it", async () => {
    const fake = new FakeSdk();
    init(fake.sdk);
    await settle();
    const content = fake.settingsSlots[0]?.content as {
      definition: { component: Component };
    };
    for (let i = 0; i < 2; i++) {
      // Caido draws the slot each time its settings page opens.
      const w = mount(content.definition.component, {
        attachTo: document.body,
      });
      await settle();
      expect(w.element.id).toBe("plugin--hirdman-radar");
      expect(w.findAll("[data-setting]")).toHaveLength(11);
      w.unmount();
      expect(document.body.querySelectorAll("[data-setting]")).toHaveLength(0);
    }
  });
});
