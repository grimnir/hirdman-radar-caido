import { type HostResult, ResultStore, rowsFromJson } from "../../src/index";

/** The moment the loading tests call now; future check times are brought back to it. */
export const NOW = Date.parse("2026-11-20T12:00:00Z");

interface LoadOptions {
  readonly domain?: string;
  readonly maxChars?: number;
  readonly maxRows?: number;
}

/** What Burp's ResultsJson.readInto does: puts the saved rows, card and history into `store`, and returns the notes. */
export function loadInto(
  store: ResultStore,
  json: string | undefined,
  options: LoadOptions = {},
  nowMs: number = NOW,
): string[] {
  const block = rowsFromJson(json, nowMs, {
    ...options,
    held: store.all().length,
  });
  for (const row of block.rows) store.put(row);
  store.restoreCards(block.cards);
  store.restoreHistories(block.histories);
  return block.errors;
}

/** What Burp's ResultsJson.read does: a new store with the saved block in it. */
export function load(
  json: string | undefined,
  options: LoadOptions = {},
  nowMs: number = NOW,
): { store: ResultStore; errors: string[] } {
  const store = new ResultStore();
  const errors = loadInto(store, json, options, nowMs);
  return { store, errors };
}

export function hostsOf(store: ResultStore): string[] {
  return store.all().map((r: HostResult) => r.host);
}
