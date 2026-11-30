import { detectLoginPage, type LoginPage } from "../model/login-page";
import type { ResultStore } from "../model/result-store";

/**
 * A response Burp already had, as the Caido adapter hands it over. Nothing here reads the network: `bodyStart` is called
 * only when a decision needs the body, and returns the decoded start of it (inflated by the adapter, at most the
 * adapter's cap). Java inflated gzip and deflate itself (BodyReader.inflatePrefix); that is not ported.
 */
export interface SeenResponse {
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
  readonly method: string;
  /** Path with or without a query string; the query is dropped before anything is kept. */
  readonly path: string;
  readonly status: number;
  /** A response header by name, any case; undefined when absent. */
  readonly headers: (name: string) => string | undefined;
  /** The names of all response headers, for the host search. Without it only the usual host-carrying headers are read. */
  readonly headerNames?: readonly string[];
  /** The Content-Type header's value. */
  readonly contentType?: string;
  /** Size of the body in bytes, or of the message when the adapter has no better number. */
  readonly bodyLength: number;
  readonly bodyStart: () => Uint8Array;
  readonly requestId: string;
}

// not ported: HttpResponseReceived, Montoya's MimeType guess and ByteArray.indexOf (the adapter gives SeenResponse and the decoded start of the body)
// not ported: BodyReader.inflatePrefix, where Java inflated gzip and deflate (the adapter's job; the budget check on Content-Encoding stays)

/** No login page is this big; a bigger response is not touched at all. */
export const MAX_SEEN_BODY = 8 * 1024 * 1024;

export interface LoginWatchCaps {
  /** Bodies searched on one host without finding a password field, after which its pages are no longer read. */
  readonly perHost: number;
  /** Only this much of a body is searched. */
  readonly bodyBytes: number;
}

export const LOGIN_WATCH_CAPS: LoginWatchCaps = {
  perHost: 30,
  bodyBytes: 512 * 1024,
};

const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const INFLATABLE = new Set(["gzip", "x-gzip", "deflate"]);

/** The media type of a Content-Type value: lower-case, without parameters. */
export function mediaType(contentType: string | undefined): string {
  return (contentType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/** What the password field check reads of a response: its size, its headers and the start of its body. */
type BodyOf = Pick<SeenResponse, "bodyLength" | "headers" | "bodyStart">;

/** Whether the headers state the response is bigger than the cap, by Content-Length or by the reported size. */
export function tooBig(
  r: Pick<SeenResponse, "bodyLength" | "headers">,
): boolean {
  if (r.bodyLength > MAX_SEEN_BODY) return true;
  const length = r.headers("Content-Length")?.trim();
  return (
    length !== undefined &&
    /^[0-9]+$/.test(length) &&
    Number(length) > MAX_SEEN_BODY
  );
}

/**
 * A body the adapter could decode: not compressed, or gzip or deflate. Brotli and the rest are skipped before any
 * budget is spent.
 */
export function readableEncoding(r: Pick<SeenResponse, "headers">): boolean {
  const encoding = r.headers("Content-Encoding")?.trim().toLowerCase() ?? "";
  return encoding === "" || encoding === "identity" || INFLATABLE.has(encoding);
}

/** "password", as lower-case byte values. */
const WORD = [112, 97, 115, 115, 119, 111, 114, 100];
/** "type", as lower-case byte values. */
const TYPE = [116, 121, 112, 101];

/** What the regex's \s matches in Latin-1 text: space, tab, line breaks, form feed, vertical tab and no-break space. */
function isSpace(b: number): boolean {
  return b === 0x20 || (b >= 9 && b <= 13) || b === 0xa0;
}

function lower(b: number | undefined): number {
  return (b ?? 0) | 0x20;
}

/**
 * Whether the bytes hold type, optional spaces, "=", optional spaces, an optional quote and "password", in any case: the
 * regex /type\s*=\s*["']?password/i, run on the bytes. Each "password" is found first and what stands before it checked
 * backwards, so no string is built, no TextDecoder is needed and the work is linear.
 */
function hasPasswordField(bytes: Uint8Array): boolean {
  const last = bytes.length - WORD.length;
  // The native search finds each "p" and "P"; most bodies hold few.
  let low = bytes.indexOf(112);
  let up = bytes.indexOf(80);
  for (;;) {
    const i = low >= 0 && (up < 0 || low < up) ? low : up;
    if (i < 0 || i > last) return false;
    if (i === low) low = bytes.indexOf(112, i + 1);
    else up = bytes.indexOf(80, i + 1);
    if (passwordFieldAt(bytes, i)) return true;
  }
}

/** Whether "password" starts at `i` with the type, "=" and optional quote before it. */
function passwordFieldAt(bytes: Uint8Array, i: number): boolean {
  let j = 1;
  while (j < WORD.length && lower(bytes[i + j]) === WORD[j]) j++;
  if (j < WORD.length) return false;
  let q = i;
  if (q > 0 && (bytes[q - 1] === 0x22 || bytes[q - 1] === 0x27)) q--;
  while (q > 0 && isSpace(bytes[q - 1] ?? 0)) q--;
  if (q === 0 || bytes[q - 1] !== 0x3d) return false;
  q--;
  while (q > 0 && isSpace(bytes[q - 1] ?? 0)) q--;
  if (q < TYPE.length) return false;
  return TYPE.every((t, k) => lower(bytes[q - TYPE.length + k]) === t);
}

/** Whether a Content-Type states HTML; a response that states none is not guessed at. */
export function isHtml(contentType: string | undefined): boolean {
  return HTML_TYPES.has(mediaType(contentType));
}

/**
 * Whether the start of the body holds a password field. A response whose headers state it is bigger than
 * MAX_SEEN_BODY is not read, and only the first `bodyBytes` are searched, as bytes: nothing is decoded.
 */
export function showsPasswordField(
  r: BodyOf,
  bodyBytes = LOGIN_WATCH_CAPS.bodyBytes,
): boolean {
  if (tooBig(r)) return false;
  return hasPasswordField(r.bodyStart().subarray(0, bodyBytes));
}

/**
 * Notes login pages of hosts the plugin has a row for, from responses Caido already has. A body is read only for a
 * host without any login page yet, only for HTML and only its start. Nothing is sent anywhere.
 */
export class LoginWatch {
  private readonly scans = new Map<string, number>();

  constructor(
    private readonly store: ResultStore,
    private readonly caps: LoginWatchCaps = LOGIN_WATCH_CAPS,
  ) {}

  /** The login page noted by this response, or undefined when it noted none. */
  seen(r: SeenResponse): LoginPage | undefined {
    const row = this.store.peek(r.host);
    if (row === undefined) return undefined;
    const known = row.login;
    if (known?.kind === "KNOWN_PATH") return undefined;
    const host = row.host;
    const path = r.path.split(/[?#]/, 1)[0];
    const page = detectLoginPage(
      path,
      r.status,
      r.headers,
      () =>
        known === undefined &&
        this.budgetLeft(host) &&
        this.html(r) &&
        readableEncoding(r) &&
        this.withinBudget(host) &&
        this.passwordField(r),
    );
    return page !== undefined && this.store.noteLogin(host, page)
      ? page
      : undefined;
  }

  /**
   * The type the headers state decides: only HTML goes on. A page that states none is not guessed at. The rule "body only
   * for HTML, on a host with a row and no login page yet" is LoginWatch's; HostHarvest has its own (text types, any host).
   */
  private html(r: SeenResponse): boolean {
    return isHtml(r.contentType);
  }

  /** Whether the host still has body reads left; does not use one up. */
  private budgetLeft(host: string): boolean {
    return (this.scans.get(host) ?? 0) < this.caps.perHost;
  }

  /** Counts one more body read on the host, up to the budget, and says whether this one is still within it. */
  private withinBudget(host: string): boolean {
    const scanned = this.scans.get(host) ?? 0;
    this.scans.set(host, Math.min(scanned + 1, this.caps.perHost));
    return scanned < this.caps.perHost;
  }

  private passwordField(r: SeenResponse): boolean {
    return showsPasswordField(r, this.caps.bodyBytes);
  }
}
