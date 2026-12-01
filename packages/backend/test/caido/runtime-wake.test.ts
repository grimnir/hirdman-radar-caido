/* eslint-disable compat/compat -- tests run in Node */
import { describe, expect, it } from "vitest";

import { wakeAfter, wakingSdk } from "../../src/caido/runtime-wake";
import type { BackendSDK } from "../../src/types";
import { gate } from "../fakes/fake-sdk";

/** Lets every queued promise run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("wakeAfter", () => {
  it("wakes once an async callback has settled, not before, and keeps its answer", async () => {
    let wakes = 0;
    const g = gate<string>();
    const cb = wakeAfter(
      () => g.promise,
      () => {
        wakes++;
      },
    );
    const answer = cb();
    await settle();
    expect(wakes).toBe(0);
    g.open("done");
    expect(await answer).toBe("done");
    expect(wakes).toBe(1);
  });

  it("wakes after an async callback rejects and passes the rejection on", async () => {
    let wakes = 0;
    const cb = wakeAfter(
      () => Promise.reject(new Error("refused")),
      () => {
        wakes++;
      },
    );
    await expect(cb()).rejects.toThrow("refused");
    expect(wakes).toBe(1);
  });

  it("wakes after a callback that answers at once and gives its answer as it is", () => {
    let wakes = 0;
    const cb = wakeAfter(
      (n: number) => n + 1,
      () => {
        wakes++;
      },
    );
    expect(cb(1)).toBe(2);
    expect(wakes).toBe(1);
  });

  it("wakes after a callback that throws and throws on", () => {
    let wakes = 0;
    const cb = wakeAfter(
      () => {
        throw new Error("broken");
      },
      () => {
        wakes++;
      },
    );
    expect(() => cb()).toThrow("broken");
    expect(wakes).toBe(1);
  });
});

describe("wakingSdk", () => {
  type Cb = (...args: unknown[]) => unknown;

  function fakeSdk(): {
    sdk: BackendSDK;
    registered: Map<string, Cb>;
    handlers: Map<string, Cb>;
    logs: string[];
  } {
    const registered = new Map<string, Cb>();
    const handlers = new Map<string, Cb>();
    const logs: string[] = [];
    const sdk = {
      console: {
        log: (s: string) => logs.push(s),
      },
      meta: { version: () => "0.3.0" },
      api: {
        register: (name: string, cb: Cb) => registered.set(name, cb),
        send: (name: string) => logs.push(`sent ${name}`),
      },
      events: {
        onInterceptResponse: (cb: Cb) => handlers.set("response", cb),
        onProjectChange: (cb: Cb) => handlers.set("project", cb),
        onFindingCreated: (cb: Cb) => handlers.set("finding", cb),
      },
    };
    return {
      sdk: sdk as unknown as BackendSDK,
      registered,
      handlers,
      logs,
    };
  }

  it("makes every API method and every event handler wake once it has settled", async () => {
    const f = fakeSdk();
    let wakes = 0;
    const s = wakingSdk(f.sdk, () => {
      wakes++;
    });
    const api = s.api as unknown as { register(name: string, cb: Cb): void };
    api.register("snapshot", () => Promise.resolve("rows"));
    s.events.onFindingCreated(() => Promise.resolve());
    s.events.onProjectChange(() => undefined);
    s.events.onInterceptResponse(() => undefined);

    expect(await f.registered.get("snapshot")?.()).toBe("rows");
    expect(wakes).toBe(1);
    await f.handlers.get("finding")?.();
    expect(wakes).toBe(2);
    f.handlers.get("project")?.();
    f.handlers.get("response")?.();
    expect(wakes).toBe(4);
  });

  it("leaves the rest of the SDK as it is", () => {
    const f = fakeSdk();
    const s = wakingSdk(f.sdk, () => undefined);
    s.console.log("hello");
    (s.api as unknown as { send(name: string): void }).send("radar:rows");
    expect(f.logs).toEqual(["hello", "sent radar:rows"]);
    expect(s.meta.version()).toBe("0.3.0");
  });
});
