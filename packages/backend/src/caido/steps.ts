import type { Clock } from "core";

/** Queued steps run in order, at most this many per tick of the clock, so Caido's own work goes on between them. */
export const STEPS_PER_TICK = 50;
/** Steps waiting beyond this many are dropped: under a burst the scope tests and colours of the excess are skipped. */
export const MAX_WAITING_STEPS = 10_000;

const FELL_BEHIND =
  "Hirdman Radar: the traffic work fell behind and skipped some responses";

/** A step and the log line its failure gets. */
interface Step {
  readonly run: () => Promise<void>;
  readonly failure: string;
}

/**
 * Work the response handler hands on: a queue run in order on the microtask queue, at most STEPS_PER_TICK steps per tick
 * of the clock, so the proxy is never held up by it. A step that fails is reported to `failed` and the next one runs.
 * `shift()` on an array of up to MAX_WAITING_STEPS items is linear per step, which is cheap at this cap.
 */
export class Steps {
  private readonly waiting: Step[] = [];
  private running = false;

  constructor(
    private readonly clock: Clock,
    private readonly failed: (failure: string, cause: unknown) => void,
  ) {}

  /** Queues the step; false when the queue is full and the step was dropped, so the caller can undo what it noted. */
  add(failure: string, run: () => Promise<void>): boolean {
    if (this.waiting.length >= MAX_WAITING_STEPS) {
      this.report(FELL_BEHIND, undefined);
      return false;
    }
    this.waiting.push({ run, failure });
    if (!this.running) {
      this.running = true;
      void Promise.resolve().then(() => this.work());
    }
    return true;
  }

  private async work(): Promise<void> {
    try {
      let done = 0;
      for (
        let step = this.waiting.shift();
        step !== undefined;
        step = this.waiting.shift()
      ) {
        try {
          await step.run();
        } catch (e) {
          this.report(step.failure, e);
        }
        if (++done >= STEPS_PER_TICK && this.waiting.length > 0) {
          done = 0;
          await this.clock.sleep(0);
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** A log that throws must not stall the queue or reach the caller. */
  private report(failure: string, cause: unknown): void {
    try {
      this.failed(failure, cause);
    } catch {
      // Nowhere left to report it.
    }
  }
}
