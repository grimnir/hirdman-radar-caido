/** Time for everything that waits. `sleep` rejects with an Error named "AbortError" when its signal aborts. */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** The longest delay setTimeout takes; a longer sleep is cut to it, and callers look at `now()` again. */
const MAX_TIMER_MS = 2_147_483_647;

function abortError(): Error {
  const e = new Error("The sleep was aborted");
  e.name = "AbortError";
  return e;
}

/** The only place in core that reads the system clock or sets a timer. */
/* eslint-disable compat/compat -- the plugin runs in Caido's modern JavaScript runtime */
export const realClock: Clock = {
  now: () => Date.now(),
  sleep(ms, signal) {
    if (signal?.aborted === true) {
      return Promise.reject(abortError());
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(abortError());
      };
      const timer = setTimeout(
        () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        Math.min(Math.max(0, ms), MAX_TIMER_MS),
      );
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  },
};

/* eslint-enable compat/compat */

export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === "AbortError";
}
