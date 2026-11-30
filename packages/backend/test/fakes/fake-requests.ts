/* eslint-disable compat/compat -- tests run in Node */
import type { RequestSendOptions, RequestSendPayload } from "caido:utils";

import type { RequestSpec } from "./caido-utils";

/** An answer as Caido hands it over; `sent` is the request's headers as Caido reports them. */
export interface Answer {
  status?: number;
  headers?: Record<string, string[]>;
  /** undefined: Caido gives no Body at all. */
  body?: Uint8Array | string;
  sent?: Record<string, string[]>;
}

interface Call {
  readonly spec: RequestSpec;
  readonly options: RequestSendOptions | undefined;
}

type Step = (spec: RequestSpec) => Promise<RequestSendPayload>;

function bytesOf(body: Uint8Array | string): Uint8Array {
  return typeof body === "string" ? new TextEncoder().encode(body) : body;
}

/** The request's headers as Caido sent them by default: the plugin's own plus Host. */
function sentByDefault(spec: RequestSpec): Record<string, string[]> {
  const host = /^[a-z]+:\/\/([^/?#]*)/i.exec(spec.url)?.[1] ?? "";
  const sent: Record<string, string[]> = { Host: [host], ...spec.headers };
  if (spec.body !== undefined) {
    sent["Content-Length"] = [String(bytesOf(spec.body).length)];
  }
  return sent;
}

/** A payload with what the transport reads; the rest of Caido's objects is left out. */
function payload(spec: RequestSpec, a: Answer): RequestSendPayload {
  const body = a.body === undefined ? undefined : bytesOf(a.body);
  const sent = a.sent ?? sentByDefault(spec);
  return {
    request: { getHeaders: () => sent },
    response: {
      getCode: () => a.status ?? 200,
      getHeaders: () => a.headers ?? {},
      getBody: () =>
        body === undefined
          ? undefined
          : { toRaw: () => body, length: body.length },
    },
  } as unknown as RequestSendPayload;
}

/**
 * sdk.requests with a scripted send: answers in order, records every call. Once the script is empty the server given
 * to `serve` answers; without one the send fails.
 */
export class FakeRequests {
  readonly calls: Call[] = [];
  private readonly script: Step[] = [];
  private server: ((spec: RequestSpec) => Promise<Answer>) | undefined;

  /** Answers every send the script does not. */
  serve(server: (spec: RequestSpec) => Promise<Answer>): this {
    this.server = server;
    return this;
  }

  answer(a: Answer): this {
    this.script.push((spec) => Promise.resolve(payload(spec, a)));
    return this;
  }

  fail(e: unknown): this {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- Caido may reject with anything
    this.script.push(() => Promise.reject(e));
    return this;
  }

  /** The next send resolves without a response, which the SDK's types say cannot happen. */
  noResponse(sent?: Record<string, string[]>): this {
    this.script.push((spec) =>
      Promise.resolve({
        request: { getHeaders: () => sent ?? sentByDefault(spec) },
      } as unknown as RequestSendPayload),
    );
    return this;
  }

  /** The next send resolves with a response whose reading throws `e`, as a bug in Caido's API or the reader would. */
  unreadableResponse(e: unknown, sent?: Record<string, string[]>): this {
    this.script.push((spec) =>
      Promise.resolve({
        request: { getHeaders: () => sent ?? sentByDefault(spec) },
        response: {
          getHeaders: () => {
            throw e;
          },
        },
      } as unknown as RequestSendPayload),
    );
    return this;
  }

  /** The next send never settles, as when the server never answers and Caido never gives up. */
  hang(): this {
    this.script.push(() => new Promise<RequestSendPayload>(() => {}));
    return this;
  }

  send(
    spec: unknown,
    options?: RequestSendOptions,
  ): Promise<RequestSendPayload> {
    const s = spec as RequestSpec;
    this.calls.push({ spec: s, options });
    const step = this.script.shift();
    if (step !== undefined) return step(s);
    const server = this.server;
    if (server === undefined) {
      return Promise.reject(new Error("no answer scripted"));
    }
    return server(s).then((a) => payload(s, a));
  }
}
