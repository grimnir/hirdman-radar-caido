import { RequestSpec, type RequestsSDK, type Response } from "caido:utils";
import {
  type Clock,
  MAX_BODY,
  readBody,
  type Reply,
  reply,
  TOO_LARGE_MESSAGE,
  TransportError,
} from "core";

import {
  checkComplete,
  hostOf,
  isCaidoTimeout,
  type LeafTransport,
  never,
  noResponse,
  type SentReply,
  timedOut,
  withSentHeaders,
} from "./answer";

/** The part of Caido's SDK this transport uses. */
interface SendSdk {
  readonly requests: Pick<RequestsSDK, "send">;
}

/**
 * Sends through Caido's own HTTP stack, so Caido's upstream proxy applies (spike 1). Nothing is saved to the
 * project's history and no upstream plugin sees the request: another plugin could add cookies that the sent request
 * would not show (spike 2). Caido does not follow redirects here: a 3xx comes back as the answer.
 *
 * Caido's own timeouts do not work (spike 1), so the wait ends at the requested time by a race with the clock; the
 * request itself is not stopped. Caido inflates gzip itself, drops Content-Encoding and sets Content-Length (spike 1).
 */
export function sendTransport(sdk: SendSdk, clock: Clock): LeafTransport {
  return {
    async send(req): Promise<SentReply> {
      const host = hostOf(req.url);
      const spec = new RequestSpec(req.url);
      spec.setMethod(req.method);
      for (const [name, value] of Object.entries(req.headers)) {
        spec.setHeader(name, value);
      }
      if (req.body !== undefined) {
        // Caido sets Content-Length from the body.
        spec.setBody(req.body);
      }
      const stop = new AbortController();
      const timer = clock.sleep(req.timeoutMs, stop.signal).then(
        () => {
          throw timedOut(host, req.timeoutMs);
        },
        () => never<never>(),
      );
      let sent;
      try {
        // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern JavaScript runtime
        sent = await Promise.race([
          sdk.requests.send(spec, { save: false, plugins: false }),
          timer,
        ]);
      } catch (e) {
        if (e instanceof TransportError) throw e;
        if (isCaidoTimeout(e)) {
          throw new TransportError("timeout", noResponse(host, e).message);
        }
        throw noResponse(host, e);
      } finally {
        stop.abort();
      }
      // What Caido sent is known before the answer is read: every outcome from here carries it, so the guard can
      // refuse a request that left with credentials even when its answer fails on its own.
      const request = sent.request as typeof sent.request | undefined;
      const sentHeaderNames =
        request === undefined ? undefined : Object.keys(request.getHeaders());
      try {
        const answer = readAnswer(host, sent.response);
        return sentHeaderNames === undefined
          ? answer
          : { ...answer, sentHeaderNames };
      } catch (e) {
        // Only a failure of the answer carries what was sent; a bug in the reader surfaces as itself.
        if (!(e instanceof TransportError) || sentHeaderNames === undefined) {
          throw e;
        }
        throw withSentHeaders(e, sentHeaderNames);
      }
    },
  };
}

/** The answer as a Reply: size cap, complete body, UTF-8 text. */
function readAnswer(host: string, response: Response | undefined): Reply {
  if (response === undefined) {
    throw noResponse(host);
  }
  const named: Record<string, string> = {};
  for (const [name, values] of Object.entries(response.getHeaders())) {
    const first = values[0];
    if (first !== undefined) named[name] = first;
  }
  const status = response.getCode();
  const headers = reply(status, named, "").headers;
  const body = response.getBody();
  if (body !== undefined && body.length > MAX_BODY) {
    throw new TransportError("too-large", TOO_LARGE_MESSAGE);
  }
  const bytes = body?.toRaw() ?? new Uint8Array(0);
  if (bytes.length > MAX_BODY) {
    throw new TransportError("too-large", TOO_LARGE_MESSAGE);
  }
  checkComplete(host, status, headers, bytes.length);
  return reply(status, headers, readBody(bytes, headers["content-encoding"]));
}
