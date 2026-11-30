/* eslint-disable compat/compat -- tests run in Node */
import { DEFAULT_OPTIONS, type Options } from "core";
import { describe, expect, it } from "vitest";

import { Settings } from "../../src/services/settings";
import { reopen, setup } from "../storage/samples";

// Ports the reading cases of Java RadarSettingsTest. Burp kept each setting in its user settings under the setting's
// label; here each option is a row of the global settings table, under the option's name, as JSON. Settings are not per
// project: only the Private switch is (ProjectSwitch).

/** The option names are the stored keys: renaming one resets that setting for every user. Do not edit this list. */
const STORED_KEYS = [
  "serverUrl",
  "directTls",
  "autoFindings",
  "includeOutOfScope",
  "lowest",
  "watchTraffic",
  "highlight",
  "recheckNotChecked",
  "attempts",
  "alwaysRescan",
  "harvest",
];

describe("settings", () => {
  it("settings persist in the settings table and survive reload", async () => {
    const s = await setup();
    const settings = new Settings(s.repo);
    expect(settings.options()).toEqual(DEFAULT_OPTIONS);
    expect(await settings.load()).toEqual(DEFAULT_OPTIONS);
    expect(s.db.rows("settings"), "defaults are not written").toEqual([]);
    const changed: Options = {
      ...DEFAULT_OPTIONS,
      serverUrl: "https://radar.example.org",
      directTls: true,
      lowest: "HIGH",
      watchTraffic: true,
      harvest: false,
    };
    expect(
      await settings.update({
        serverUrl: "https://radar.example.org",
        directTls: true,
        lowest: "HIGH",
        watchTraffic: true,
        harvest: false,
      }),
    ).toEqual(changed);
    expect(settings.options()).toEqual(changed);
    expect(s.db.rows("settings")).toEqual([
      { key: "serverUrl", value: '"https://radar.example.org"' },
      { key: "directTls", value: "true" },
      { key: "lowest", value: '"HIGH"' },
      { key: "watchTraffic", value: "true" },
      { key: "harvest", value: "false" },
    ]);
    const again = new Settings(reopen(s));
    expect(await again.load()).toEqual(changed);
    expect(again.options()).toEqual(changed);
    // Every option is read under its own name.
    for (const [i, key] of STORED_KEYS.entries()) {
      await s.repo.setSetting(key, Object.values(DEFAULT_OPTIONS)[i]);
    }
    expect(await new Settings(reopen(s)).load()).toEqual(DEFAULT_OPTIONS);
    expect(Object.keys(DEFAULT_OPTIONS)).toEqual(STORED_KEYS);
  });

  it("attempts clamp to 1..10", async () => {
    const s = await setup();
    await s.repo.setSetting("attempts", 0);
    expect((await new Settings(s.repo).load()).attempts).toBe(1);
    await s.repo.setSetting("attempts", -3);
    expect((await new Settings(s.repo).load()).attempts).toBe(1);
    await s.repo.setSetting("attempts", 50);
    expect((await new Settings(s.repo).load()).attempts).toBe(10);
    await s.repo.setSetting("attempts", 7);
    const settings = new Settings(s.repo);
    expect((await settings.load()).attempts).toBe(7);
    expect((await settings.update({ attempts: 99 })).attempts).toBe(10);
    expect(await s.repo.getSetting("attempts")).toBe(10);
    expect((await settings.update({ attempts: 0 })).attempts).toBe(1);
    expect(await s.repo.getSetting("attempts")).toBe(1);
  });

  it("readsEveryField", async () => {
    const s = await setup();
    await s.repo.setSetting("serverUrl", " https://radar.example.com/ ");
    await s.repo.setSetting("autoFindings", false);
    await s.repo.setSetting("includeOutOfScope", true);
    await s.repo.setSetting("lowest", "MEDIUM");
    await s.repo.setSetting("watchTraffic", true);
    await s.repo.setSetting("recheckNotChecked", false);
    await s.repo.setSetting("attempts", 3);
    await s.repo.setSetting("alwaysRescan", true);
    expect(await new Settings(s.repo).load()).toEqual({
      ...DEFAULT_OPTIONS,
      serverUrl: " https://radar.example.com/ ",
      autoFindings: false,
      includeOutOfScope: true,
      lowest: "MEDIUM",
      watchTraffic: true,
      recheckNotChecked: false,
      attempts: 3,
      alwaysRescan: true,
    });
  });

  it("oddSeverityAndAttemptsFallBack", async () => {
    const s = await setup();
    await s.repo.setSetting("lowest", "CRITICAL");
    await s.repo.setSetting("attempts", 0);
    const o = await new Settings(s.repo).load();
    expect(o.lowest).toBe("LOW");
    expect(o.attempts).toBe(1);
    await s.repo.setSetting("lowest", "HIGH");
    expect((await new Settings(s.repo).load()).lowest).toBe("HIGH");
  });

  it("a stored value of the wrong type or unreadable JSON gives that option its default", async () => {
    const s = await setup();
    await s.repo.setSetting("watchTraffic", "yes");
    await s.repo.setSetting("attempts", 3);
    s.db.sync
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
      .run("harvest", "{not json");
    expect(await new Settings(s.repo).load()).toEqual({
      ...DEFAULT_OPTIONS,
      attempts: 3,
    });
  });

  it("an update ignores unknown keys and values of the wrong type", async () => {
    const s = await setup();
    const settings = new Settings(s.repo);
    await settings.load();
    const odd = {
      watchTraffic: "yes",
      lowest: "NONE",
      other: 1,
      highlight: true,
    } as unknown as Partial<Options>;
    expect(await settings.update(odd)).toEqual({
      ...DEFAULT_OPTIONS,
      highlight: true,
    });
    expect(s.db.rows("settings")).toEqual([
      { key: "highlight", value: "true" },
    ]);
  });

  it("a change made while the settings load is kept", async () => {
    const s = await setup();
    await s.repo.setSetting("attempts", 3);
    await s.repo.setSetting("watchTraffic", true);
    const settings = new Settings(s.repo);
    const loading = settings.load();
    const updating = settings.update({ watchTraffic: false });
    const loaded = await loading;
    await updating;
    expect(loaded).toEqual({ ...DEFAULT_OPTIONS, attempts: 3 });
    expect(settings.options()).toEqual({ ...DEFAULT_OPTIONS, attempts: 3 });
    expect(await new Settings(reopen(s)).load()).toEqual({
      ...DEFAULT_OPTIONS,
      attempts: 3,
    });
  });

  it("a failed save rejects and keeps the change in memory", async () => {
    const s = await setup();
    const settings = new Settings(s.repo);
    await settings.load();
    const boom = new Error("disk full");
    s.repo.setSetting = () => Promise.reject(boom);
    await expect(settings.update({ watchTraffic: true })).rejects.toBe(boom);
    expect(settings.options().watchTraffic).toBe(true);
  });
});
