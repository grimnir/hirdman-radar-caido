import type { Clock } from "../../src/jobs/clock";

interface Sleeper {
  readonly wakeAt: number;
  readonly resolve: () => void;
}

/** How many microtask turns code woken by one sleep gets to schedule its next sleep before time moves on. */
const SETTLE_TURNS = 50;

// An async no-op: awaiting it costs one microtask turn.
async function turn(): Promise<void> {}

async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TURNS; i++) {
    await turn();
  }
}

/** A clock that moves only when a test moves it, as after the machine slept. */
export class TestClock implements Clock {
  private current: number;
  private sleepers: Sleeper[] = [];

  constructor(startMs: number) {
    this.current = startMs;
  }

  now(): number {
    return this.current;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) {
      return Promise.reject(abortError());
    }
    // eslint-disable-next-line compat/compat -- runs in Node
    return new Promise<void>((resolve, reject) => {
      const sleeper: Sleeper = {
        wakeAt: this.current + Math.max(0, ms),
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const onAbort = (): void => {
        this.sleepers = this.sleepers.filter((s) => s !== sleeper);
        reject(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.sleepers.push(sleeper);
    });
  }

  /** Moves time on, waking each due sleep in time order and letting the woken code run before the next one. */
  async advance(ms: number): Promise<void> {
    const target = this.current + ms;
    for (;;) {
      const due = this.sleepers
        .filter((s) => s.wakeAt <= target)
        .sort((a, b) => a.wakeAt - b.wakeAt)[0];
      if (due === undefined) break;
      this.sleepers = this.sleepers.filter((s) => s !== due);
      this.current = Math.max(this.current, due.wakeAt);
      due.resolve();
      await settle();
    }
    this.current = target;
    await settle();
  }
}

function abortError(): Error {
  const e = new Error("The sleep was aborted");
  e.name = "AbortError";
  return e;
}
