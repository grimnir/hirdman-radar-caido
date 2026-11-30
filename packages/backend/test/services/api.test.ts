/* eslint-disable compat/compat -- tests run in Node */
import type { RadarApi } from "shared";
import { describe, expect, it } from "vitest";

import { NOT_WIRED, registerApi } from "../../src/services/api";
import type { BackendSDK } from "../../src/types";

/** Every method of RadarApi: the type makes this list name each one exactly once. */
const METHODS: Record<keyof RadarApi, true> = {
  snapshot: true,
  findAndCheck: true,
  findSubdomains: true,
  showSavedScan: true,
  checkHosts: true,
  checkTop: true,
  checkInScope: true,
  cancelJob: true,
  retryJob: true,
  removeFinished: true,
  createFindings: true,
  triage: true,
  remove: true,
  setPrivate: true,
  setScope: true,
  getOptions: true,
  setOptions: true,
  exportFile: true,
  importJson: true,
  copyText: true,
  diagnostics: true,
  loginExchange: true,
  hostFacts: true,
  checkServer: true,
  dismissNotice: true,
};

type Callback = (sdk: unknown, ...args: unknown[]) => unknown;

/** A backend SDK that only records what is registered. */
function fakeSdk(): { sdk: BackendSDK; registered: Map<string, Callback> } {
  const registered = new Map<string, Callback>();
  const sdk = {
    api: {
      register: (name: string, callback: Callback) => {
        expect(registered.has(name), `${name} registered twice`).toBe(false);
        registered.set(name, callback);
      },
      send: () => undefined,
    },
  } as unknown as BackendSDK;
  return { sdk, registered };
}

describe("backend API", () => {
  it("every RadarApi key is registered", () => {
    const { sdk, registered } = fakeSdk();
    registerApi(sdk, {});
    expect([...registered.keys()].sort()).toEqual(Object.keys(METHODS).sort());
  });

  it("a method that is not wired yet rejects with not wired", async () => {
    const { sdk, registered } = fakeSdk();
    registerApi(sdk, {});
    expect(NOT_WIRED).toBe("not wired");
    for (const [name, callback] of registered) {
      await expect(
        Promise.resolve().then(() => callback(sdk, "x")),
        name,
      ).rejects.toThrow("not wired");
    }
  });

  it("a wired method gets the frontend's arguments and its answer goes back", async () => {
    const { sdk, registered } = fakeSdk();
    const calls: unknown[][] = [];
    const service = {
      prefix: "checked",
      checkHosts(hosts: string[], again: boolean): Promise<void> {
        calls.push([this.prefix, hosts, again]);
        return Promise.resolve();
      },
      diagnostics: () => Promise.resolve("Hirdman Radar diagnostics\n"),
    };
    registerApi(sdk, service);
    await registered.get("checkHosts")?.(sdk, ["a.example.com"], true);
    expect(calls).toEqual([["checked", ["a.example.com"], true]]);
    expect(await registered.get("diagnostics")?.(sdk)).toBe(
      "Hirdman Radar diagnostics\n",
    );
    await expect(
      Promise.resolve().then(() => registered.get("snapshot")?.(sdk)),
    ).rejects.toThrow("not wired");
  });

  it("a handler that throws rejects instead of throwing into Caido", async () => {
    const { sdk, registered } = fakeSdk();
    const boom = new Error("boom");
    registerApi(sdk, {
      remove: () => {
        throw boom;
      },
    });
    const result = registered.get("remove")?.(sdk, ["a.example.com"]);
    expect(result).toBeInstanceOf(Promise);
    await expect(result).rejects.toBe(boom);
  });
});
