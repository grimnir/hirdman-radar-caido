import {
  classifyAddedHeaders,
  parseServerUrl,
  type Transport,
  TRANSPORT_HEADERS,
  TransportError,
} from "core";

import { type LeafTransport, sentHeadersOf } from "./answer";

/** The headers the radar client sets, lower-cased; a request with any other is a bug in the plugin. */
const ALLOWED_HEADERS: ReadonlySet<string> = new Set([
  "user-agent",
  "accept",
  "accept-encoding",
  "content-type",
]);

const PRIVATE = "Private project: nothing is sent to the radar server";
const OTHER_HOST =
  "Only the Server URL is contacted; this request was for another address";
/** No spaces, controls or anything past ASCII: the client encodes what it puts in a URL. */
const PLAIN_URL = /^[\x21-\x7e]+$/;

/** A request goes only to the Server URL's scheme, host and port; a Server URL that does not parse allows nothing. */
function forServer(url: string, serverUrl: string): boolean {
  let origin: string;
  try {
    origin = parseServerUrl(serverUrl).origin;
  } catch {
    return false;
  }
  return PLAIN_URL.test(url) && url.startsWith(`${origin}/`);
}

/**
 * Caido's rules or plugins could add the target's cookies or tokens to any request it sends. A request that left with
 * such credentials is reported and its answer dropped, so the job stops instead of sending them again. Other added
 * headers are noted once and the request goes on.
 */
function checkSentHeaders(
  sentNames: readonly string[],
  own: Readonly<Record<string, string>>,
  warn: (key: string, text: string) => void,
): void {
  const expected = new Set(TRANSPORT_HEADERS);
  for (const name of Object.keys(own)) expected.add(name.toLowerCase());
  const added = classifyAddedHeaders(sentNames, expected);
  if (added.credentials.length > 0) {
    const message = `Caido added credentials to the radar request (${added.credentials.join(", ")}). Exclude the radar server from Caido's rules that change requests.`;
    warn("added-credentials", `Hirdman Radar: ${message}`);
    throw new TransportError("altered", message);
  }
  if (added.other.length > 0) {
    warn(
      "added-other",
      `Hirdman Radar: Caido added headers to the radar request (${added.other.join(", ")}). They are sent to the radar server too.`,
    );
  }
}

interface GuardOptions {
  /** The transport to send through; asked again for each request. */
  inner: () => LeafTransport;
  serverUrl: () => string;
  /** The project's Private switch; a switch that cannot be read counts as Private. */
  isPrivate: (projectId: string) => Promise<boolean>;
  /** Notes for the plugin's log, each kind once (see repeatedFailureLog). */
  warn: (key: string, text: string) => void;
}

/**
 * Checks every request before it leaves, in this order: the project is not Private, the URL is the Server URL's,
 * the headers are the client's own. Once Caido reports the sent request, its headers must not carry credentials,
 * whether the answer is good or failed; "altered" wins over any other outcome (only send reports them; fetch goes
 * around Caido).
 */
export function guardedTransport(o: GuardOptions): Transport {
  return {
    async send(req) {
      let off: boolean;
      try {
        off = await o.isPrivate(req.projectId);
      } catch {
        off = true;
      }
      if (off) {
        throw new TransportError("blocked-private", PRIVATE);
      }
      if (!forServer(req.url, o.serverUrl())) {
        throw new TransportError("blocked-host", OTHER_HOST);
      }
      for (const name of Object.keys(req.headers)) {
        if (!ALLOWED_HEADERS.has(name.toLowerCase())) {
          throw new Error(`radar request header not allowed: ${name}`);
        }
      }
      let r;
      try {
        r = await o.inner().send(req);
      } catch (e) {
        // A request that left with credentials is "altered" whatever else went wrong with its answer: a network
        // failure would be retried and send them again.
        const sent = sentHeadersOf(e);
        if (sent !== undefined) checkSentHeaders(sent, req.headers, o.warn);
        throw e;
      }
      if (r.sentHeaderNames !== undefined) {
        checkSentHeaders(r.sentHeaderNames, req.headers, o.warn);
      }
      return { status: r.status, headers: r.headers, body: r.body };
    },
  };
}
