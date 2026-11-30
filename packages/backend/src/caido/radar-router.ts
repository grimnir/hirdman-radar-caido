import type { SendRequest, Transport } from "core";

import { gotNoHeaders } from "./answer";

const SUBDOMAINS_PATH = "/api/v1/subdomains";

function isSubdomainList(req: SendRequest): boolean {
  if (req.method !== "GET") return false;
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(req.url)?.[1];
  return path === SUBDOMAINS_PATH;
}

interface RouterOptions {
  /** Through Caido's sdk.requests.send, guarded. */
  send: Transport;
  /** Through fetch from caido:http, guarded. */
  fetch: Transport;
  /** The setting "Direct connection with certificate check". */
  direct: () => boolean;
}

/**
 * Picks the way for each request (design 6.2). With the direct setting on, everything goes through fetch and nothing
 * through send. Otherwise everything goes through send except GET /api/v1/subdomains: send gives up waiting for the
 * answer's headers after 30 s and the server may search for 60 s, so the list goes through fetch, and once more
 * through send only when fetch failed before any answer headers came (refused, DNS, TLS). Once headers came, any
 * failure stands (a body cut short, too large or unreadable, any status), as do a timeout and a block. Each attempt
 * passes its transport's guard: pass guarded transports in.
 */
export function radarRouter(o: RouterOptions): Transport {
  return {
    async send(req) {
      if (o.direct()) {
        return o.fetch.send(req);
      }
      if (!isSubdomainList(req)) {
        return o.send.send(req);
      }
      try {
        return await o.fetch.send(req);
      } catch (e) {
        if (gotNoHeaders(e)) {
          return o.send.send(req);
        }
        throw e;
      }
    },
  };
}
