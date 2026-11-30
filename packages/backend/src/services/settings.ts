import { DEFAULT_OPTIONS, type Options, readOptions } from "core";

import type { Repo } from "../storage/repo";

/** Each option is a row of the settings table under its own name; renaming an option resets it for every user. */
const KEYS = Object.keys(DEFAULT_OPTIONS) as (keyof Options)[];

/**
 * The plugin settings, port of Java RadarSettings' reading part. Burp kept them in its user settings; here they are
 * global rows of the settings table, as JSON, one per option, so a value that does not read resets only that option.
 * They are kept in memory once loaded, as the request path reads them; until then they are the defaults.
 */
export class Settings {
  private current: Options = DEFAULT_OPTIONS;
  /** The changes made while a load reads, which are newer than what it reads. */
  private changedWhileLoading:
    Partial<Record<keyof Options, unknown>> | undefined;

  constructor(private readonly repo: Repo) {}

  /** The settings now; cheap, so read them before every job and request. */
  options(): Options {
    return this.current;
  }

  /**
   * Reads every setting from the settings table: a missing or odd value is its default and attempts are clamped to
   * 1..10. A change made while it reads wins over what it read.
   */
  async load(): Promise<Options> {
    const changed: Partial<Record<keyof Options, unknown>> = {};
    this.changedWhileLoading = changed;
    const stored: Partial<Record<keyof Options, unknown>> = {};
    try {
      for (const key of KEYS) stored[key] = await this.repo.getSetting(key);
    } finally {
      if (this.changedWhileLoading === changed) {
        this.changedWhileLoading = undefined;
      }
    }
    this.current = readOptions(changed, readOptions(stored));
    return this.current;
  }

  /**
   * Takes the known settings of the right type from `change` (attempts clamped) and saves them. A setting given again
   * with the value it has is saved too, so a save that failed can be made again. The change counts at once, before it
   * is saved; when a save fails the promise rejects with its error.
   */
  async update(change: Partial<Options>): Promise<Options> {
    const before = this.current;
    const next = readOptions(change, before);
    this.current = next;
    const keys = KEYS.filter(
      (key) => next[key] !== before[key] || change[key] === next[key],
    );
    for (const key of keys) {
      if (this.changedWhileLoading !== undefined) {
        this.changedWhileLoading[key] = next[key];
      }
    }
    // Queued now, with the change in memory: the repo writes in order, so a later update's writes come after these.
    // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
    await Promise.all(keys.map((key) => this.repo.setSetting(key, next[key])));
    return next;
  }
}
