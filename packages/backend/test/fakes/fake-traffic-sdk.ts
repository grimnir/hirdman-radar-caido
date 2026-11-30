/* eslint-disable compat/compat -- tests run in Node */
import type {
  GraphQLResponse,
  Project,
  Request,
  RequestsConnection,
  RequestsQuery,
  Response,
} from "caido:utils";

import type { BackendSDK } from "../../src/types";

/** A proxied response as a test describes it. */
export interface TrafficSpec {
  readonly host?: string;
  readonly path?: string;
  readonly method?: string;
  readonly status?: number;
  /** Left out: the response states no Content-Type. */
  readonly contentType?: string;
  /** Other response headers, by name as sent. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  /** The length Caido states for the body, when the test needs it larger than the bytes. */
  readonly bodyLength?: number;
  /** Caido gives no Body at all. */
  readonly noBody?: boolean;
  /** getBody() throws, as a bug in Caido's API would. */
  readonly bodyThrows?: boolean;
  /** The colour the request already has in HTTP History; "" or left out is none. */
  readonly color?: string;
}

type Events = BackendSDK["events"];
type Handler = Parameters<Events["onInterceptResponse"]>[0];
type ProjectHandler = Parameters<Events["onProjectChange"]>[0];

interface TrafficPair {
  readonly id: string;
  readonly request: Request;
  readonly response: Response;
}

/** A request Caido keeps, for the traffic lookups: its host and whether it got a response. */
interface Stored {
  readonly host: string;
  readonly answered: boolean;
}

const READ_COLOR = /request\(id: \$id\) \{ metadata \{ color \} \}/;
const SET_COLOR = /updateRequestMetadata\(id: \$id, input: \$input\)/;
const TRAFFIC_FILTER = /^req\.host\.eq:"([^"\\]*)" and resp\.code\.gt:0$/;

/** A Caido project with an id; the plugin reads nothing else of it. */
function projectOf(id: string): Project {
  return { getId: () => id } as unknown as Project;
}

function bytesOf(body: string | Uint8Array | undefined): Uint8Array {
  if (body === undefined) return new Uint8Array(0);
  return typeof body === "string" ? new TextEncoder().encode(body) : body;
}

/**
 * Caido as the traffic hook and the history marks see it: the response event, the current project, HTTP History colours
 * read and written through GraphQL, and the requests query the traffic lookups use. Every GraphQL call and query is
 * written to `calls`. Request ids start at 1 in each fake, as they do in each Caido project.
 */
export class FakeTrafficSdk {
  current: string | undefined;
  /** Request id to its colour, "" for none; a request the map lacks is not stored in the current project. */
  readonly colors = new Map<string, string>();
  /** The colours the plugin wrote, in order. */
  readonly writes: { readonly id: string; readonly color: string }[] = [];
  readonly calls: string[] = [];
  readonly stored: Stored[] = [];
  /** How many times getBody() and toRaw() were called. */
  bodyCalls = 0;
  rawReads = 0;
  /** Runs inside the colour read, before it answers. */
  duringRead: () => void = () => undefined;
  failGraphql: Error | undefined;
  private handler: Handler | undefined;
  private readonly projectHandlers: ProjectHandler[] = [];
  private nextId = 1;

  constructor(current: string | undefined) {
    this.current = current;
  }

  /** A response pair as the proxy hands it over; its request is stored with the colour the spec gives. */
  pair(spec: TrafficSpec = {}): TrafficPair {
    const id = String(this.nextId++);
    const host = spec.host ?? "a.example.com";
    this.colors.set(id, spec.color ?? "");
    this.stored.push({ host: host.toLowerCase(), answered: true });
    const headers: Record<string, string> = { ...spec.headers };
    if (spec.contentType !== undefined)
      headers["Content-Type"] = spec.contentType;
    const header = (name: string): string[] | undefined => {
      const found = Object.keys(headers).find(
        (n) => n.toLowerCase() === name.toLowerCase(),
      );
      return found === undefined ? undefined : [headers[found] ?? ""];
    };
    const bytes = bytesOf(spec.body);
    const body = {
      length: spec.bodyLength ?? bytes.length,
      toRaw: () => {
        this.rawReads++;
        return bytes;
      },
    };
    const request = {
      getId: () => id,
      getHost: () => host,
      getPort: () => 443,
      getTls: () => true,
      getMethod: () => spec.method ?? "GET",
      getPath: () => spec.path ?? "/",
      getQuery: () => "",
    } as unknown as Request;
    const response = {
      getCode: () => spec.status ?? 200,
      getHeader: header,
      getHeaders: () =>
        Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, [v]])),
      getBody: () => {
        this.bodyCalls++;
        if (spec.bodyThrows === true) throw new Error("broken getBody");
        return spec.noBody === true ? undefined : body;
      },
    } as unknown as Response;
    return { id, request, response };
  }

  /** Hands one response to the hook, as Caido does once the proxy has it. */
  deliver(spec: TrafficSpec = {}): TrafficPair {
    const p = this.pair(spec);
    this.deliverPair(p);
    return p;
  }

  deliverPair(p: TrafficPair): void {
    void this.hook()(this.caido(), p.request, p.response);
  }

  /** The SDK as the callbacks get it; they read nothing of it. */
  caido(): BackendSDK {
    return this.sdk as unknown as BackendSDK;
  }

  /** The callback the plugin gave onInterceptResponse. */
  hook(): Handler {
    if (this.handler === undefined) throw new Error("no hook installed");
    return this.handler;
  }

  /** The user opens another project (undefined: none); request ids and colours start over, as in a new project. */
  switchProject(id: string | undefined): void {
    this.current = id;
    this.colors.clear();
    for (const h of this.projectHandlers) {
      void h(this.caido(), id === undefined ? null : projectOf(id));
    }
  }

  /** A request Caido keeps for the host without a response, as the plugin's GET / record. */
  record(host: string): void {
    this.stored.push({ host, answered: false });
  }

  private graphql<T>(
    query: string,
    variables: Record<string, unknown> | undefined,
  ): Promise<GraphQLResponse<T>> {
    if (this.failGraphql !== undefined) return Promise.reject(this.failGraphql);
    const id = String(variables?.["id"]);
    if (READ_COLOR.test(query)) {
      this.calls.push(`read ${id}`);
      this.duringRead();
      const color = this.colors.get(id);
      // Caido answers null for a request without a colour, and for an id the project does not hold.
      const request =
        color === undefined
          ? null
          : { metadata: { color: color === "" ? null : color } };
      return Promise.resolve({ data: { request } as T });
    }
    if (SET_COLOR.test(query)) {
      const input = variables?.["input"] as Record<string, unknown>;
      const color = String(input["color"]);
      this.calls.push(`write ${id} ${color}`);
      if (!this.colors.has(id)) {
        return Promise.resolve({
          errors: [
            { message: "no request", locations: [], path: [], extensions: {} },
          ],
        });
      }
      this.colors.set(id, color);
      this.writes.push({ id, color });
      return Promise.resolve({
        data: { updateRequestMetadata: { metadata: { color } } } as T,
      });
    }
    return Promise.resolve({
      errors: [
        { message: "unknown query", locations: [], path: [], extensions: {} },
      ],
    });
  }

  private query(): RequestsQuery {
    let filter = "";
    let first = Number.POSITIVE_INFINITY;
    const q = {
      filter: (f: string) => {
        filter = f;
        return q;
      },
      first: (n: number) => {
        first = n;
        return q;
      },
      execute: (): Promise<RequestsConnection> => {
        this.calls.push(`query ${filter} first ${String(first)}`);
        const m = TRAFFIC_FILTER.exec(filter);
        if (m === null) {
          return Promise.reject(
            new Error(`the fake does not read the filter ${filter}`),
          );
        }
        const items = this.stored
          .filter((s) => s.host === m[1] && s.answered)
          .slice(0, first)
          .map((s) => ({ cursor: s.host, request: {}, response: {} }));
        return Promise.resolve({ items } as unknown as RequestsConnection);
      },
    };
    return q as unknown as RequestsQuery;
  }

  readonly sdk = {
    events: {
      onInterceptResponse: (cb: Handler) => {
        this.handler = cb;
      },
      onProjectChange: (cb: ProjectHandler) => {
        this.projectHandlers.push(cb);
      },
    },
    projects: {
      getCurrent: () =>
        Promise.resolve(
          this.current === undefined ? undefined : projectOf(this.current),
        ),
    },
    requests: { query: () => this.query() },
    graphql: {
      execute: <T>(query: string, variables?: Record<string, unknown>) =>
        this.graphql<T>(query, variables),
    },
  };
}
