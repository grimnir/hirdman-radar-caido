import type { Clock } from "core";

import type { Log } from "../storage/db";

/** How often the server line and the project's state are looked at. */
const TICK_MS = 1000;
/** The server's limits are asked again this often, as the hours' allowance comes back. */
const HOURLY_MS = 60 * 60_000;

const FAILED = "Hirdman Radar: the server line could not be updated";

/**
 * The one timer of the plugin's server line: `tick` every TICK_MS (the Server URL settles, a Private change shows) and
 * `hourly` once an hour. Time is counted in ticks, so a wall clock set back or on moves nothing.
 */
export class MetaSchedule {
  private readonly stop = new AbortController();
  private started = false;

  constructor(
    private readonly clock: Clock,
    private readonly tick: () => void,
    private readonly hourly: () => void,
    private readonly log: Log,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.loop();
  }

  close(): void {
    this.stop.abort();
  }

  private async loop(): Promise<void> {
    let sinceHour = 0;
    while (!this.stop.signal.aborted) {
      try {
        await this.clock.sleep(TICK_MS, this.stop.signal);
      } catch {
        // Aborted by close.
        return;
      }
      sinceHour += TICK_MS;
      try {
        if (sinceHour >= HOURLY_MS) {
          sinceHour = 0;
          this.hourly();
        }
        this.tick();
      } catch (e) {
        this.log(FAILED, e);
      }
    }
  }
}
