/* eslint-disable compat/compat -- tests run in Node */
// Stands in for Caido's "caido:http" in tests (see the alias in vitest.config.ts). By default it is Node's own fetch,
// so a test can talk to a local server; a test can swap in a scripted fetch with useFetch.

/** What the plugin passes to fetch: Caido's RequestOpts, plus the redirect mode. */
export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: Blob;
  signal?: AbortSignal;
  redirect?: string;
}

type FetchFn = (input: string, init?: FetchInit) => Promise<Response>;

const nodeFetch: FetchFn = (input, init) =>
  globalThis.fetch(input, init as RequestInit);

let current: FetchFn = nodeFetch;

/** Swaps the fetch behind the module; undefined puts Node's fetch back. */
export function useFetch(f: FetchFn | undefined): void {
  current = f ?? nodeFetch;
}

export function fetch(input: string, init?: FetchInit): Promise<Response> {
  return current(input, init);
}

export const Blob = globalThis.Blob;
