import {
  reply,
  type Reply,
  type SendRequest,
  type Transport,
  TransportError,
  type TransportFailure,
} from "../../src/index";

/** One request the fake saw, with the URL split the way a server sees it. */
interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
  readonly timeoutMs: number;
  readonly projectId: string;
  readonly url: string;
}

type Answer =
  { kind: "reply"; reply: Reply } | { kind: "fail"; error: TransportError };

/** A scripted Transport: answers from a queue, records every request. An empty queue answers 500. */
export class FakeTransport implements Transport {
  private readonly script: Answer[] = [];
  private readonly seen: Recorded[] = [];
  private dropAll = false;

  /** Queues one answer; headers are a name to value map. */
  reply(status: number, body: string, headers?: Record<string, string>): this {
    this.script.push({ kind: "reply", reply: reply(status, headers, body) });
    return this;
  }

  /** Queues a transport failure. */
  fail(failure: TransportFailure, message: string): this {
    this.script.push({
      kind: "fail",
      error: new TransportError(failure, message),
    });
    return this;
  }

  /** Every request from now on fails as if the connection closed without an answer. */
  dropConnections(): this {
    this.dropAll = true;
    return this;
  }

  requests(): readonly Recorded[] {
    return [...this.seen];
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- the Transport contract is async
  async send(req: SendRequest): Promise<Reply> {
    const m = /^https?:\/\/[^/?#]*([^?#]*)(?:\?([^#]*))?/.exec(req.url);
    this.seen.push({
      method: req.method,
      path: m?.[1] ?? "",
      query: m?.[2],
      headers: req.headers,
      body: req.body,
      timeoutMs: req.timeoutMs,
      projectId: req.projectId,
      url: req.url,
    });
    if (this.dropAll) {
      throw new TransportError(
        "network",
        "connection closed without an answer",
      );
    }
    const a = this.script.shift();
    if (a === undefined) return reply(500, {}, "no scripted answer");
    if (a.kind === "fail") throw a.error;
    return a.reply;
  }
}
