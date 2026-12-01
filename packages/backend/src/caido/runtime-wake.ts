import type { BackendSDK } from "../types";

/**
 * Makes Caido's runtime poll the plugin's pending work again. Caido runs the backend on rquickjs (git 7ef9dd4 in
 * caido-cli 0.59.0), whose scheduler keeps a single waker for all the futures the plugin started: timers, database
 * calls, GraphQL, requests. A call into the plugin (an API method or an event handler) that does not settle at once
 * polls that scheduler with its own waker, which replaces the runtime driver's. Once that call has ended, a future that
 * becomes ready wakes the finished call, nothing polls it, and every timer and Caido call of the plugin stands still
 * until the next call from Caido. Only a newly spawned future wakes the driver directly, and setTimeout spawns one.
 * Seen live: the event handler of the radar's own findings ended like that, so findings and job polls stopped for
 * minutes. Reported upstream at https://github.com/caido/caido/issues/2311; this workaround can go once Caido fixes it.
 */
export type Wake = () => void;

/** Spawns a timer that does nothing: enough to wake the driver, which then polls everything that is ready. */
export const startTimer: Wake = () => {
  setTimeout(() => undefined, 0);
};

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as { then?: unknown }).then === "function"
  );
}

/**
 * The callback, waking the runtime once it has settled: right after a callback that answers or throws at once, and in
 * the job that sees the promise of an async one settle, which runs after the call last polled the scheduler. The answer
 * or the error is passed on unchanged.
 */
export function wakeAfter<A extends unknown[], R>(
  callback: (...args: A) => R,
  wake: Wake,
): (...args: A) => R {
  return (...args: A): R => {
    let out: R;
    try {
      out = callback(...args);
    } catch (e) {
      wake();
      throw e;
    }
    if (!isThenable(out)) {
      wake();
      return out;
    }
    return out.then(
      (value) => {
        wake();
        return value;
      },
      (error: unknown) => {
        wake();
        throw error;
      },
    ) as R;
  };
}

/** The object with its own functions bound to it, and `own` in place of some of its members. */
function override<T extends object>(target: T, own: Partial<T>): T {
  return new Proxy(target, {
    get(t, key) {
      if (Object.prototype.hasOwnProperty.call(own, key)) {
        return own[key as keyof T];
      }
      const v: unknown = Reflect.get(t, key, t);
      return typeof v === "function" ? (v as () => unknown).bind(t) : v;
    },
  });
}

type Callback = (...args: unknown[]) => unknown;

/**
 * The SDK whose API methods and event handlers wake the runtime once they have settled (see Wake). Everything else is
 * Caido's own.
 */
export function wakingSdk(sdk: BackendSDK, wake: Wake): BackendSDK {
  const api = sdk.api as unknown as {
    register(name: string, callback: Callback): void;
  };
  const events = sdk.events as unknown as Record<string, unknown>;
  const wakingApi = override(api, {
    register: (name, callback) => {
      api.register(name, wakeAfter(callback, wake));
    },
  });
  const wakingEvents = new Proxy(events, {
    get(t, key) {
      const v: unknown = Reflect.get(t, key, t);
      if (typeof v !== "function") return v;
      const on = v as (callback: Callback, ...rest: unknown[]) => unknown;
      if (typeof key !== "string" || !key.startsWith("on")) return on.bind(t);
      return (callback: Callback, ...rest: unknown[]) =>
        on.call(t, wakeAfter(callback, wake), ...rest);
    },
  });
  return override(sdk, {
    api: wakingApi as unknown as BackendSDK["api"],
    events: wakingEvents as unknown as BackendSDK["events"],
  });
}
