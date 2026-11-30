import { ApiException } from "../api/api-exception";
import { parseServerUrl } from "../api/connection";
import { ServerUrlError } from "../api/errors";
import type { Limits, Meta } from "../api/meta";
import { oneLine } from "../api/text";
import { EXPORT_NOTE } from "../export/export";
import type { MetaGate } from "../jobs/meta-gate";
import { cannotReach, namesSettings } from "../jobs/status-text";
import { DEFAULT_OPTIONS } from "../options";

import { limitsLine } from "./limits-text";
import type { ViewLink } from "./view-link";

/** A Server URL is asked about once it has stayed the same this long, not on every key typed. */
export const SETTLE_MS = 1000;
/** A refresh after a finished job waits at least this long after the last question, so jobs do not crowd /meta. */
export const REFRESH_GAP_MS = 10_000;
/** The default Server URL's host, which the server line does not name. */
export const DEFAULT_HOST = parseServerUrl(DEFAULT_OPTIONS.serverUrl).host;
const PARTIAL = "Partial check, about a third of a full HIRDMAN review.";

/** The server line under the results table; `links` holds the "Open settings" link of a line that sends the user there. */
export interface ServerLine {
  readonly text: string;
  readonly tryAgain: boolean;
  readonly links: readonly ViewLink[];
}

const SETTINGS_LINK: ViewLink = {
  label: "Open settings",
  action: "open-settings",
};

function line(text: string, tryAgain: boolean, settings = false): ServerLine {
  return {
    text,
    tryAgain,
    links: settings || namesSettings(text) ? [SETTINGS_LINK] : [],
  };
}

export const SERVER_LINE_NONE: ServerLine = line("", false);
export const SERVER_LINE_UNEXPECTED: ServerLine = line(
  "Could not check the radar server: unexpected error. Details are in Caido's plugin logs.",
  true,
);
/** Trying again would give the same line. */
export const OFF_FOR_PROJECT: ServerLine = line(
  "Private project: nothing is sent to the radar server.",
  false,
);

/**
 * The line for a server that answered: the host when it is not the default server, the limits, and the server's
 * announcement. The server's plugin versions are ignored, because Caido updates plugins from its store.
 */
export function serverLinePassed(
  m: Meta,
  host: string | undefined = DEFAULT_HOST,
): ServerLine {
  const parts: string[] = [];
  if (host !== undefined && host !== DEFAULT_HOST)
    parts.push(`Server: ${host}.`);
  const limits = limitsLine(m.limits);
  if (limits !== undefined) parts.push(limits);
  const note =
    m.notes.announcement === undefined ? "" : oneLine(m.notes.announcement);
  if (note !== "") parts.push(note);
  return line(parts.join(" "), false);
}

export function serverLineFailed(
  e: ApiException,
  host: string,
  directTls = false,
): ServerLine {
  switch (e.kind) {
    case "unreachable":
      return line(cannotReach(host, directTls), true);
    case "http":
      return line(
        `Cannot connect to the radar server: HTTP ${e.status}.`,
        true,
      );
    case "malformed":
      return line("The radar server sent an unexpected answer.", true);
  }
}

export function serverLineBadUrl(problem: string): ServerLine {
  return line(problem, false, true);
}

/** The server's counts-only note when it gave one, then the coverage line. */
export function serverFooter(m: Meta | undefined): string {
  const note = m === undefined ? "" : oneLine(m.notes.countsOnly);
  return `${note === "" ? EXPORT_NOTE : note} ${PARTIAL}`;
}

/** The settings the line depends on. */
export interface StatusOptions {
  readonly serverUrl: string;
  /** A private project: nothing is sent. */
  readonly offForProject: boolean;
  /** Direct connection with certificate check; only then does the "Cannot reach" line name the certificate. */
  readonly directTls: boolean;
}

export interface ServerStatusDeps {
  options(): StatusOptions;
  gate: MetaGate;
  /** GET /meta on the Server URL; rejects with an ApiException when the server does not answer. */
  meta(): Promise<Meta>;
  log(message: string, cause?: unknown): void;
  /** Milliseconds from any steady clock. */
  nowMs(): number;
}

function problemOf(url: string): { origin: string; host: string } | string {
  try {
    return parseServerUrl(url);
  } catch (e) {
    if (e instanceof ServerUrlError) return e.message;
    throw e;
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * The server line and the footer note. A /meta answer that reaches the gate, from a check here or from a job, updates the
 * line. Time and the questions come from `deps`, so the debouncing runs without a clock of its own.
 */
export class ServerStatus {
  line: ServerLine = SERVER_LINE_NONE;
  footer = serverFooter(undefined);

  private readonly listeners: (() => void)[] = [];
  private readonly pending = new Set<Promise<unknown>>();
  private watchedUrl: string | undefined;
  private watchedOff = false;
  private checked = false;
  private typedUrl: string | undefined;
  private typedAt = 0;
  private serverCheck = 0;
  private refreshDue = false;
  private asked = false;
  private askedAt = 0;

  constructor(private readonly d: ServerStatusDeps) {
    d.gate.addServerListener((server, m) => this.showMeta(server, m));
  }

  /** Called whenever the line or the footer changed. */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** Resolves when every question started so far has been answered. */
  async whenIdle(): Promise<void> {
    while (this.pending.size > 0) {
      // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
      await Promise.allSettled([...this.pending]);
    }
  }

  /** Asks the server again when the project switch has changed, or the Server URL has changed and settled. */
  watch(): void {
    const o = this.d.options();
    if (!this.checked || o.offForProject !== this.watchedOff) {
      void this.check();
      return;
    }
    if (o.serverUrl === this.watchedUrl) {
      this.typedUrl = undefined;
      this.refreshIfDue(o);
      return;
    }
    const now = this.d.nowMs();
    if (o.serverUrl !== this.typedUrl) {
      this.typedUrl = o.serverUrl;
      this.typedAt = now;
    } else if (now - this.typedAt >= SETTLE_MS) {
      void this.check();
    }
  }

  /** A job finished: the hosts left on the line are asked again soon. */
  jobFinished(): void {
    this.refreshDue = true;
  }

  /** One /meta question after finished jobs, never in a private project; a failed one keeps the line as it is. */
  private refreshIfDue(o: StatusOptions): void {
    if (!this.refreshDue) return;
    const now = this.d.nowMs();
    const server = problemOf(o.serverUrl);
    if (o.offForProject || typeof server === "string") {
      this.refreshDue = false;
    } else if (!this.asked || now - this.askedAt >= REFRESH_GAP_MS) {
      this.refreshDue = false;
      this.asked = true;
      this.askedAt = now;
      this.track(this.refresh(server.origin));
    }
  }

  private async refresh(origin: string): Promise<void> {
    try {
      this.d.gate.passed(origin, await this.d.meta());
    } catch (e) {
      this.d.gate.refreshFailed(origin);
      this.d.log(
        `Hirdman Radar: the server's limits could not be asked again: ${messageOf(e)}`,
      );
    }
  }

  /** /meta once; a later check makes the answer of an earlier one stale. */
  async check(): Promise<void> {
    const o = this.d.options();
    this.checked = true;
    this.refreshDue = false;
    this.asked = true;
    this.askedAt = this.d.nowMs();
    this.typedUrl = undefined;
    this.watchedUrl = o.serverUrl;
    this.watchedOff = o.offForProject;
    const check = ++this.serverCheck;
    if (this.watchedOff) {
      this.show(OFF_FOR_PROJECT);
      return;
    }
    const server = problemOf(o.serverUrl);
    if (typeof server === "string") {
      this.show(serverLineBadUrl(server));
      return;
    }
    const done = this.ask(server, o.directTls).then((failed) => {
      if (failed !== undefined && check === this.serverCheck) this.show(failed);
    });
    this.track(done);
    await done;
  }

  /** Undefined when the server answered: the answer reaches the line through the gate. */
  private async ask(
    server: { origin: string; host: string },
    directTls: boolean,
  ): Promise<ServerLine | undefined> {
    try {
      this.d.gate.passed(server.origin, await this.d.meta());
      return undefined;
    } catch (e) {
      if (e instanceof ApiException) {
        this.d.log(`Hirdman Radar: server check failed: ${e.message}`);
        return serverLineFailed(e, server.host, directTls);
      }
      this.d.log("Hirdman Radar: server check failed", e);
      return SERVER_LINE_UNEXPECTED;
    }
  }

  /** The limits asked afresh, since the line's /meta answer may be old; undefined when unknown. */
  async limitsNow(
    o: StatusOptions = this.d.options(),
  ): Promise<Limits | undefined> {
    // Nothing is sent in a private project, on any path.
    if (o.offForProject || typeof problemOf(o.serverUrl) === "string") {
      return undefined;
    }
    try {
      return (await this.d.meta()).limits;
    } catch {
      // The job reports server problems itself.
      return undefined;
    }
  }

  /** An answer about another server than the current Server URL, or in a private project, leaves the line. */
  private showMeta(server: string, m: Meta): void {
    const o = this.d.options();
    const current = problemOf(o.serverUrl);
    if (
      o.offForProject ||
      typeof current === "string" ||
      current.origin !== server
    ) {
      return;
    }
    this.line = serverLinePassed(m, current.host);
    this.footer = serverFooter(m);
    this.changed();
  }

  private show(l: ServerLine): void {
    this.line = l;
    this.changed();
  }

  private changed(): void {
    for (const l of [...this.listeners]) l();
  }

  private track(p: Promise<unknown>): void {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }
}
