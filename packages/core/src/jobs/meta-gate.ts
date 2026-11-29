import type { Meta } from "../api/meta";

import { type Clock, realClock } from "./clock";

/** An answer older than this is asked for again, so limits the server lowers reach the plugin within the hour. */
const MAX_AGE_MS = 60 * 60_000;
/** After a failed refresh the old answer serves this long before a job asks again. */
const RETRY_FAILED_MS = 5 * 60_000;

const API_VERSION = 1;
const API_CHANGED =
  "The server's API changed. Update Hirdman Radar in Caido's plugin store.";

/**
 * Remembers the last /meta answer, for which server and when. A job asks again when the server changed or the answer
 * is an hour old.
 */
export class MetaGate {
  private server: string | undefined;
  private meta: Meta | undefined;
  private at: number | undefined;
  /** Set after a failed refresh: until then the old answer counts as fresh. */
  private keepUntil: number | undefined;
  private readonly listeners: ((server: string, meta: Meta) => void)[] = [];

  constructor(private readonly clock: Clock = realClock) {}

  needsCheck(server: string): boolean {
    return this.fresh(server) === undefined;
  }

  passed(server: string, meta: Meta): void {
    this.server = server;
    this.meta = meta;
    this.at = this.clock.now();
    this.keepUntil = undefined;
    for (const l of [...this.listeners]) l(server, meta);
  }

  last(): Meta | undefined {
    return this.meta;
  }

  /** The last answer when it came from `server`, read at once with its server. */
  lastFor(server: string): Meta | undefined {
    return server === this.server ? this.meta : undefined;
  }

  /**
   * The last answer from `server` if it is less than an hour old, or kept after a failed refresh; a clock set back
   * makes it old.
   */
  fresh(server: string): Meta | undefined {
    const when = this.at;
    if (when === undefined) return undefined;
    const now = this.clock.now();
    const age = now - when;
    const kept =
      this.keepUntil !== undefined && now < this.keepUntil && now >= when;
    return kept || (age >= 0 && age < MAX_AGE_MS)
      ? this.lastFor(server)
      : undefined;
  }

  /** A refresh of the answer from `server` failed: the old one serves a few more minutes, so jobs do not each ask. */
  refreshFailed(server: string): void {
    if (server === this.server && this.meta !== undefined) {
      this.keepUntil = this.clock.now() + RETRY_FAILED_MS;
    }
  }

  addListener(onMeta: (meta: Meta) => void): void {
    this.listeners.push((_s, m) => onMeta(m));
  }

  /** Also gets the server the answer came from. */
  addServerListener(onMeta: (server: string, meta: Meta) => void): void {
    this.listeners.push(onMeta);
  }

  /**
   * Why the plugin must not send: the server speaks another API version. `minPluginVersion` and
   * `latestPluginVersion` are ignored, because Caido updates plugins from its store.
   */
  apiVersionProblem(meta: Meta): string | undefined {
    return meta.apiVersion === API_VERSION ? undefined : API_CHANGED;
  }
}
