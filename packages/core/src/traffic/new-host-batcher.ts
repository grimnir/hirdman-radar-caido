import type { Clock } from "../jobs/clock";
import { isAbortError } from "../jobs/clock";
import { isPublic, normalize } from "../model/host-names";

/** Batches leave this often. */
export const BATCH_EVERY_MS = 60_000;
/** A host checked or batched within this long is skipped. */
export const SKIP_CHECKED_WITHIN_MS = 24 * 60 * 60 * 1000;

export interface NewHostBatcherOptions {
  /** The radar server's host name, read at each drain so a new Server URL counts at once; that host is never batched. */
  readonly serverHost?: () => string | undefined;
  /** Gets an error thrown by `flush`; without it the error is dropped, and the next batch still comes. */
  readonly onError?: (error: unknown) => void;
  /** Called at every fire of the 60 s timer, before the drain, whether a batch leaves or not. */
  readonly onTick?: () => void;
}

/**
 * Collects public host names seen in traffic (the caller has already decided they are in scope) and hands them out as
 * one batch at most every minute: the first offer starts a 60 s wait on the Clock, and the batch goes to `flush` when it
 * ends. A host checked or batched within a day is skipped; a batch whose check did not finish is handed back through
 * `retry` or `forget`.
 */
export class NewHostBatcher {
  /** Hosts held between drains; more than this in one minute waits for the next traffic. */
  static readonly MAX_PENDING = 1000;

  /** Host to the time it was last checked, when the caller knew it. */
  private readonly pending = new Map<string, number | undefined>();
  private readonly batched = new Map<string, number>();
  private timer: AbortController | undefined;
  private closed = false;

  constructor(
    private readonly clock: Clock,
    private readonly flush: (hosts: string[]) => void,
    private readonly options: NewHostBatcherOptions = {},
  ) {}

  /** `checkedAtMs`: when the host was last checked, if it ever was. */
  offer(host: string, checkedAtMs?: number): void {
    const h = normalize(host);
    if (h === undefined || !isPublic(h)) return;
    if (this.pending.size < NewHostBatcher.MAX_PENDING || this.pending.has(h)) {
      this.pending.set(h, checkedAtMs);
      this.arm();
    }
  }

  /** Hosts of a check that failed: they go back to the queue and leave with the next batch. */
  retry(hosts: Iterable<string>): void {
    const list = [...hosts];
    this.forget(list);
    for (const h of list) {
      if (this.pending.size >= NewHostBatcher.MAX_PENDING) break;
      if (!this.pending.has(h)) this.pending.set(h, undefined);
    }
    if (this.pending.size > 0) this.arm();
  }

  /** Hosts of a cancelled check: not queued again, but taken the next time traffic shows them. */
  forget(hosts: Iterable<string>): void {
    for (const h of hosts) this.batched.delete(h);
  }

  /** Forgets what is pending, as when the setting is turned off. */
  clear(): void {
    this.pending.clear();
  }

  /** A project change: what is pending and what is held out for a day belong to the old project and are dropped. */
  reset(): void {
    this.pending.clear();
    this.batched.clear();
  }

  /** Stops the timer for good; what is pending is dropped. */
  close(): void {
    this.closed = true;
    this.pending.clear();
    this.timer?.abort();
  }

  private arm(): void {
    if (this.timer !== undefined || this.closed) return;
    const timer = new AbortController();
    this.timer = timer;
    void this.wait(timer);
  }

  private async wait(timer: AbortController): Promise<void> {
    try {
      await this.clock.sleep(BATCH_EVERY_MS, timer.signal);
    } catch (e) {
      if (isAbortError(e)) return;
      throw e;
    }
    // Offers made while the batch is flushed arm the next wait.
    this.timer = undefined;
    try {
      this.options.onTick?.();
      const hosts = this.drain(this.clock.now());
      if (hosts.length > 0) this.flush(hosts);
    } catch (e) {
      try {
        this.options.onError?.(e);
      } catch {
        // A failing handler must not stop the next batch either.
      }
    }
  }

  /** The batch due at `now`, in the order the hosts were offered. */
  private drain(now: number): string[] {
    const since = now - SKIP_CHECKED_WITHIN_MS;
    for (const [h, t] of this.batched) {
      if (t <= since) this.batched.delete(h);
    }
    const candidates = [...this.pending].filter(([h]) => !this.batched.has(h));
    this.pending.clear();
    const server = normalize(this.options.serverHost?.());
    const out = candidates
      .filter(([h]) => h !== server)
      .filter(([, checked]) => checked === undefined || checked <= since)
      .map(([h]) => h);
    for (const h of out) this.batched.set(h, now);
    return out;
  }
}
