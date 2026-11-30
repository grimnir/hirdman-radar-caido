import type { SeenResponse } from "../../src/index";

export interface SeenOptions {
  readonly host?: string;
  readonly path?: string;
  readonly status?: number;
  readonly contentType?: string;
  /** Other response headers, by name as sent. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** The length the adapter reports, when the test needs it larger than the text. */
  readonly bodyLength?: number;
  readonly all?: boolean;
}

interface SeenSample {
  readonly response: SeenResponse;
  /** How many times the decisions asked for the body. */
  readonly reads: () => number;
}

/** A response as the adapter hands it over; the body is read through a counting spy. */
export function seen(o: SeenOptions = {}): SeenSample {
  const body = new TextEncoder().encode(o.body ?? "");
  const headers = new Map<string, string>(
    Object.entries(o.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  if (o.contentType !== undefined) {
    headers.set("content-type", o.contentType);
  }
  let reads = 0;
  const response: SeenResponse = {
    host: o.host ?? "a.example.com",
    port: 443,
    tls: true,
    method: "GET",
    path: o.path ?? "/",
    status: o.status ?? 200,
    headers: (name) => headers.get(name.toLowerCase()),
    headerNames: [...headers.keys()],
    contentType: o.contentType,
    bodyLength: o.bodyLength ?? body.length,
    bodyStart: () => {
      reads++;
      return body;
    },
    requestId: "r1",
  };
  return { response, reads: () => reads };
}
