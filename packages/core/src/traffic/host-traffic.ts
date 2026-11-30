import { hasLeaks, type HostResult } from "../model/host-result";

// not ported: SiteMap.requestResponses, the Burp thread executor and RepeatedFailure (the adapter runs `step` and logs its errors)

/** What one lookup step leaves: the wait before the next one, and the errors it met. */
export interface StepOutcome {
  readonly delayMs: number | undefined;
  readonly errors: readonly unknown[];
}

/**
 * Whether Caido has traffic for a host of the table, as a flag that is worked out and never stored or exported. It starts
 * as unknown. Hosts with leaks are looked up in the Sitemap, one host per step with a pause between steps, and from then
 * on a request for a host marks it. Nothing is sent to any host.
 */
export class HostTraffic {
  /** The wait between two lookups, so the Sitemap is walked at a gentle pace. */
  static readonly PAUSE_MS = 1000;
  /** The wait after a walk longer than SLOW_WALK_MS: a large Sitemap. */
  static readonly SLOW_PAUSE_MS = 10_000;
  static readonly SLOW_WALK_MS = 300;

  /** Hosts with traffic, and hosts the Sitemap had nothing for. Only hosts with a row get in, so both are bounded. */
  private readonly yes = new Set<string>();
  private readonly no = new Set<string>();
  private readonly pending = new Set<string>();
  private scheduled = false;
  private closed = false;
  private pause = HostTraffic.PAUSE_MS;

  /** `hasRow` says whether the host has a row; `changed` hears a new flag. */
  constructor(
    private readonly hasRow: (host: string) => boolean,
    private readonly changed: () => void,
  ) {}

  /** True when Caido has traffic for the host, false when the Sitemap had none, undefined while it is not known. */
  traffic(host: string): boolean | undefined {
    const h = host.toLowerCase();
    if (this.yes.has(h)) return true;
    return this.no.has(h) ? false : undefined;
  }

  /** A request for the host passed Caido: only hosts with a row are kept. */
  seen(host: string): void {
    if (this.closed) return;
    const h = host.toLowerCase();
    if (!this.yes.has(h) && this.hasRow(h)) {
      this.yes.add(h);
      this.no.delete(h);
      this.changed();
    }
  }

  /**
   * Hosts to look up in the Sitemap: each one once, a host that traffic already marked is skipped. True when the caller
   * must now schedule a `step` after `PAUSE_MS`; false when one is on its way or there is nothing to look up.
   */
  lookUp(hosts: Iterable<string>): boolean {
    if (this.closed) return false;
    for (const host of hosts) {
      const h = host.toLowerCase();
      if (!this.yes.has(h) && !this.no.has(h)) this.pending.add(h);
    }
    if (this.pending.size === 0 || this.scheduled) return false;
    this.scheduled = true;
    return true;
  }

  /** The rows that have leaks, for the first pass after the saved results are in. */
  lookUpRows(rows: readonly HostResult[]): boolean {
    return this.lookUp(rows.filter(hasLeaks).map((r) => r.host));
  }

  /** Unload: no more lookups, no more flags. */
  close(): void {
    this.closed = true;
    this.pending.clear();
    this.yes.clear();
    this.no.clear();
  }

  /**
   * One lookup: asks `ask` about the next host that is still unknown (true when the Sitemap has an item with a response),
   * with `now` giving the time in milliseconds to measure it. `delayMs` is the wait before the next step, undefined when
   * nothing is left. A lookup that throws leaves its host unknown, and a redraw (`changed`) that throws does not hide the
   * answer; both errors come back in `errors` and never stop the next hosts.
   */
  step(ask: (host: string) => boolean, now: () => number): StepOutcome {
    const host = this.next();
    if (host === undefined) return { delayMs: undefined, errors: [] };
    const errors: unknown[] = [];
    let found: boolean | undefined;
    let tookMs = 0;
    try {
      const start = now();
      found = ask(host);
      tookMs = now() - start;
    } catch (e) {
      errors.push(e);
    }
    const out = this.record(host, found, tookMs);
    return { delayMs: out.delayMs, errors: [...errors, ...out.errors] };
  }

  /**
   * The first half of a step whose lookup is asynchronous: the next host that is still unknown, taken off the queue, or
   * undefined when nothing is left (no step is on its way then). Its answer must come back through `record`.
   */
  next(): string | undefined {
    while (this.pending.size > 0 && !this.closed) {
      const next = this.pending.values().next().value as string;
      this.pending.delete(next);
      if (!this.yes.has(next) && !this.no.has(next)) return next;
    }
    this.scheduled = false;
    return undefined;
  }

  /**
   * The second half: what the lookup of `host` found, undefined when it failed or was not made (the host stays unknown),
   * and how long it took. Gives the wait before the next step as `step` does, with a redraw that throws in `errors`.
   */
  record(
    host: string,
    found: boolean | undefined,
    tookMs: number,
  ): StepOutcome {
    const errors: unknown[] = [];
    if (found !== undefined) {
      this.pause =
        tookMs > HostTraffic.SLOW_WALK_MS
          ? HostTraffic.SLOW_PAUSE_MS
          : HostTraffic.PAUSE_MS;
      if (!this.closed) {
        if (found) this.yes.add(host);
        else if (!this.yes.has(host)) this.no.add(host);
        try {
          this.changed();
        } catch (e) {
          errors.push(e);
        }
      }
    }
    this.scheduled = this.pending.size > 0 && !this.closed;
    return { delayMs: this.scheduled ? this.pause : undefined, errors };
  }
}
