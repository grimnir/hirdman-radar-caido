import { oneLine, type Reply, type SendRequest, TransportError } from "core";

// What both transports do with an answer and its failures, so they report the same way, and the shapes the guard
// and the transports share.

/** A Reply from a transport that knows how Caido sent the request: the header names as they left. */
export interface SentReply extends Reply {
  readonly sentHeaderNames?: readonly string[];
}

/**
 * One way to the radar server. Any Transport is one; send's replies also tell what Caido sent, and so do its failures
 * (see sentHeadersOf).
 */
export interface LeafTransport {
  send(req: SendRequest): Promise<SentReply>;
}

/** The host of a URL for messages, without the port. */
export function hostOf(url: string): string {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url)?.[1] ?? "";
  return authority.replace(/:\d*$/, "");
}

/** The text of anything thrown; Caido may throw values that are no Error (spike 1c). */
function textOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null && "message" in e) {
    const m = e.message;
    if (typeof m === "string") return m;
  }
  return String(e);
}

export function noResponse(host: string, cause?: unknown): TransportError {
  const text = cause === undefined ? "" : oneLine(textOf(cause));
  return new TransportError(
    "network",
    text === ""
      ? `No response from ${host}`
      : `No response from ${host}: ${text}`,
  );
}

/** The header names of the request Caido sent, for failures that came after Caido reported it. */
const sentHeaders = new WeakMap<TransportError, readonly string[]>();

/** Attaches the header names Caido reports for the sent request to a failure, so the guard can check them too. */
export function withSentHeaders(
  e: TransportError,
  names: readonly string[],
): TransportError {
  sentHeaders.set(e, names);
  return e;
}

/** The sent request's header names a failure carries; undefined when Caido reported no sent request. */
export function sentHeadersOf(e: unknown): readonly string[] | undefined {
  return e instanceof TransportError ? sentHeaders.get(e) : undefined;
}

/** Failures that came before any answer headers; kept apart from TransportFailure, which core sees. */
const beforeHeaders = new WeakSet<TransportError>();

/** Marks a failure as one where no answer headers came (refused, DNS, TLS): only such a fetch may be tried again. */
export function noHeaders(e: TransportError): TransportError {
  beforeHeaders.add(e);
  return e;
}

/** Whether the failure came before any answer headers. Once headers came, the server saw the request: it stands. */
export function gotNoHeaders(e: unknown): boolean {
  return e instanceof TransportError && beforeHeaders.has(e);
}

/** Caido's send names its own cutoff "Timeout" in the error text (spike 1b, and the SDK's own words). */
export function isCaidoTimeout(e: unknown): boolean {
  return /timeout/i.test(textOf(e));
}

export function timedOut(host: string, timeoutMs: number): TransportError {
  return new TransportError(
    "timeout",
    `No response from ${host} within ${timeoutMs / 1000} s`,
  );
}

export function timedOutBy(host: string, cause: unknown): TransportError {
  return new TransportError(
    "timeout",
    `No response from ${host}: ${oneLine(textOf(cause))}`,
  );
}

/** A content-encoding that changes the bytes: the body's length then is not what Content-Length counts. */
export function isEncoded(contentEncoding: string | undefined): boolean {
  const e = (contentEncoding ?? "").trim().toLowerCase();
  return e !== "" && e !== "identity";
}

/** The Content-Length header as a number, or undefined when it is missing or not plain digits. */
export function declaredLength(value: string | undefined): number | undefined {
  const v = (value ?? "").trim();
  return /^\d{1,15}$/.test(v) ? Number(v) : undefined;
}

/** Answers that have no body whatever their headers say. */
function hasNoBody(status: number): boolean {
  return (status >= 100 && status < 200) || status === 204 || status === 304;
}

/**
 * An answer whose body is shorter than its Content-Length lost its end: Caido's send closes the connection on a pause
 * of 5 s in the body and reports success with what came (spike 1b). That is no answer, never a success. An encoded
 * body is skipped: fetch hands it over inflated and keeps the wire length.
 */
export function checkComplete(
  host: string,
  status: number,
  headers: Readonly<Record<string, string>>,
  bodyLength: number,
): void {
  if (hasNoBody(status) || isEncoded(headers["content-encoding"])) return;
  const declared = declaredLength(headers["content-length"]);
  if (declared !== undefined && bodyLength < declared) {
    throw new TransportError(
      "network",
      `The answer from ${host} was cut short`,
    );
  }
}

/** A promise that never settles: what a cancelled timer leaves in a race it lost. */
export function never<T>(): Promise<T> {
  // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
  return new Promise<T>(() => {});
}
