import type { Request, Response } from "caido:utils";
import type { SeenResponse } from "core";

/** A value read once, when first asked for. */
function lazy<T>(get: () => T): () => T {
  let read = false;
  let value: T | undefined;
  return () => {
    if (!read) {
      value = get();
      read = true;
    }
    return value as T;
  };
}

/**
 * The response as core's decisions read it. Only the host is read up front; everything else is read from Caido when a
 * decision asks for it, and the body only when one needs the body.
 */
export function seenResponse(
  request: Request,
  response: Response,
  host: string,
): SeenResponse {
  const body = lazy(() => response.getBody());
  const contentType = lazy(() => response.getHeader("Content-Type")?.[0]);
  const headerNames = lazy(() => Object.keys(response.getHeaders()));
  return {
    host,
    get port() {
      return request.getPort();
    },
    get tls() {
      return request.getTls();
    },
    get method() {
      return request.getMethod();
    },
    // Caido keeps the query apart from the path.
    get path() {
      return request.getPath();
    },
    get status() {
      return response.getCode();
    },
    headers: (name) => response.getHeader(name)?.[0],
    get headerNames() {
      return headerNames();
    },
    get contentType() {
      return contentType();
    },
    get bodyLength() {
      return body()?.length ?? 0;
    },
    bodyStart: () => body()?.toRaw() ?? new Uint8Array(0),
    get requestId() {
      return request.getId();
    },
  };
}
