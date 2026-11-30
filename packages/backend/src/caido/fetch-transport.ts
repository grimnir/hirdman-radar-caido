import { Blob, fetch, type RequestOpts } from "caido:http";
import {
  type Clock,
  MAX_BODY,
  readBody,
  type Reply,
  reply,
  type SendRequest,
  TOO_LARGE_MESSAGE,
  type Transport,
  TransportError,
} from "core";

import {
  checkComplete,
  declaredLength,
  hostOf,
  isEncoded,
  never,
  noHeaders,
  noResponse,
  timedOut,
  timedOutBy,
} from "./answer";

/** Caido's fetch takes the redirect mode although its typings leave it out. */
type FetchOpts = RequestOpts & { redirect: "manual" };

const REDIRECTED =
  "The answer came from an address other than the Server URL; it is not used";

/** An abort, as Caido's fetch reports it: a DOMException that is no Error (spike 1c), or an Error named so. */
function isAbort(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    (e as { name?: unknown }).name === "AbortError"
  );
}

async function exchange(
  req: SendRequest,
  host: string,
  controller: AbortController,
): Promise<Reply> {
  const init: FetchOpts = {
    method: req.method,
    headers: { ...req.headers },
    signal: controller.signal,
    redirect: "manual",
  };
  if (req.body !== undefined) {
    init.body = new Blob([req.body]);
  }
  let r;
  try {
    r = await fetch(req.url, init);
  } catch (e) {
    // An abort is the timer's (or no answer in time): the caller turns it into a timeout.
    if (isAbort(e)) throw e;
    throw noHeaders(noResponse(host, e));
  }
  // From here the answer headers came: whatever fails now is final.
  if (r.redirected) {
    // The runtime followed a redirect it was told not to follow: the answer is not the server's.
    controller.abort();
    throw new TransportError("blocked-host", REDIRECTED);
  }
  const named: Record<string, string> = {};
  r.headers.forEach((value, name) => {
    named[name] = value;
  });
  const headers = reply(r.status, named, "").headers;
  const encoding = headers["content-encoding"];
  const declared = declaredLength(headers["content-length"]);
  if (!isEncoded(encoding) && declared !== undefined && declared > MAX_BODY) {
    controller.abort();
    throw new TransportError("too-large", TOO_LARGE_MESSAGE);
  }
  // fetch hands the body over inflated (spike 1); this is the size that counts.
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > MAX_BODY) {
    throw new TransportError("too-large", TOO_LARGE_MESSAGE);
  }
  checkComplete(host, r.status, headers, bytes.length);
  return reply(r.status, headers, readBody(bytes, encoding));
}

/**
 * Sends with fetch from caido:http: it checks the server's certificate and goes around Caido's upstream proxy
 * (spike 1), and it waits as long as its signal lets it (spike 1c), while Caido's send gives up after 30 s. The
 * signal aborts at the requested time; the wait ends then even if the runtime ignores the signal. Redirects are not
 * followed: a 3xx comes back as the answer.
 */
export function fetchTransport(clock: Clock): Transport {
  return {
    async send(req) {
      const host = hostOf(req.url);
      const controller = new AbortController();
      const stop = new AbortController();
      let late = false;
      const timer = clock.sleep(req.timeoutMs, stop.signal).then(
        () => {
          late = true;
          controller.abort();
          throw timedOut(host, req.timeoutMs);
        },
        () => never<never>(),
      );
      try {
        // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
        return await Promise.race([exchange(req, host, controller), timer]);
      } catch (e) {
        if (late) throw timedOut(host, req.timeoutMs);
        if (e instanceof TransportError) throw e;
        // No cancel reaches this transport, so an abort that was not the timer is still no answer in time.
        if (isAbort(e)) throw timedOutBy(host, e);
        throw noResponse(host, e);
      } finally {
        stop.abort();
      }
    },
  };
}
