/** Headers the transport sets on every request; the rest must be the plugin's own. */
export const TRANSPORT_HEADERS: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "connection",
]);

/** Header names that carry a login, a session or a key. */
const CREDENTIAL =
  /cookie|authorization|auth|token|session|key|secret|csrf|xsrf|password|jwt|bearer/i;

export interface AddedHeaders {
  readonly credentials: string[];
  readonly other: string[];
}

/**
 * Which headers on a radar request are not the plugin's own: the names of the added headers, each once, split into those
 * that carry credentials and the others. `expected` holds lower-case names that need no mention (the plugin's own and the
 * transport's). One rule for the check before the send (the request is dropped) and the one after it (the answer is dropped).
 */
export function classifyAddedHeaders(
  sentNames: readonly string[],
  expected: ReadonlySet<string>,
): AddedHeaders {
  const credentials: string[] = [];
  const other: string[] = [];
  for (const name of sentNames) {
    // HTTP/2 pseudo-headers carry the method, path and host.
    if (
      name.startsWith(":") ||
      expected.has(name.toLowerCase()) ||
      credentials.includes(name) ||
      other.includes(name)
    ) {
      continue;
    }
    (CREDENTIAL.test(name) ? credentials : other).push(name);
  }
  return { credentials, other };
}
