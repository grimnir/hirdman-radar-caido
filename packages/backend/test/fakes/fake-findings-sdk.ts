/* eslint-disable compat/compat -- tests run in Node */
import type {
  Finding,
  FindingSpec,
  GetFindingInput,
  GraphQLResponse,
  ID,
  Request,
  RequestsConnection,
  RequestsQuery,
} from "caido:utils";

/** A request in the fake project: real traffic, or a record the plugin made with createRequest. */
interface StoredRequest {
  readonly id: string;
  readonly host: string;
  readonly path: string;
  readonly source: string;
}

/** A finding in the fake project, by any reporter. */
interface StoredFinding {
  readonly id: string;
  readonly title: string;
  readonly description: string | undefined;
  readonly reporter: string;
  readonly dedupeKey: string | undefined;
  readonly requestId: string;
  readonly host: string;
  hidden: boolean;
}

type Fail = (what: string) => Error | undefined;

function requestOf(r: StoredRequest): Request {
  return {
    getId: () => r.id,
    getHost: () => r.host,
    getPath: () => r.path,
  } as unknown as Request;
}

function findingOf(f: StoredFinding): Finding {
  return {
    getId: () => f.id,
    getTitle: () => f.title,
    getDescription: () => f.description,
    getReporter: () => f.reporter,
    getDedupeKey: () => f.dedupeKey,
    getRequestId: () => f.requestId,
  };
}

const QUOTED = String.raw`"((?:[^"\\]|\\.)*)"`;
const FILTER = new RegExp(
  String.raw`^req\.host\.eq:${QUOTED}(?: and req\.path\.like:${QUOTED})?$`,
);

function unquote(s: string | undefined): string | undefined {
  return s?.replace(/\\(.)/g, "$1");
}

/**
 * What a filter the plugin writes asks for: req.host.eq:"<host>", optionally followed by and req.path.like:"<prefix>%",
 * which matches a path starting with the prefix, case ignored, as Caido's like does.
 */
function matcher(filter: string): (r: StoredRequest) => boolean {
  const m = FILTER.exec(filter);
  if (m === null)
    throw new Error(`the fake does not read the filter ${filter}`);
  const host = unquote(m[1]);
  const like = unquote(m[2]);
  if (like !== undefined && !like.endsWith("%")) {
    throw new Error(`the fake reads only prefix likes: ${like}`);
  }
  const prefix = like?.slice(0, -1).toLowerCase();
  return (r) =>
    r.host === host &&
    (prefix === undefined || r.path.toLowerCase().startsWith(prefix));
}

/**
 * Caido's current project as the findings code sees it: sdk.findings, sdk.requests (query and get) and the GraphQL
 * calls it makes. Every call is written to `calls`. A dedupe key is forgotten when its finding is deleted, as in Caido
 * (spike 5).
 */
export class FakeFindingsSdk {
  current: string | undefined;
  readonly requests: StoredRequest[] = [];
  readonly findings: StoredFinding[] = [];
  readonly calls: string[] = [];
  /** What createRequest was given, in order. */
  readonly created: Record<string, unknown>[] = [];
  /** Whether requests.query returns the plugin's GET / records; unknown for Caido, so off unless a test turns it on. */
  queryShowsPluginRecords = false;
  /** How many finding nodes one GraphQL page holds. */
  pageSize = 500;
  failCreate: Fail | undefined;
  failGet: Fail | undefined;
  failRequestGet: Fail | undefined;
  failQuery: Fail | undefined;
  /** Finding nodes the GraphQL list gives on its first page that are not findings at all. */
  oddNodes = 0;
  /** Runs inside requests.query's execute, before it answers. */
  duringQuery: (filter: string) => void = () => undefined;
  /** Runs inside findings.get, before it answers. */
  duringGet: (dedupeKey: string) => void = () => undefined;
  /** Runs inside findings.create, before the finding is stored. */
  duringCreate: (spec: FindingSpec) => Promise<void> | void = () => undefined;
  private nextRequest = 1;
  private nextFinding = 1;

  constructor(current: string | undefined) {
    this.current = current;
  }

  /** A request to the host as the proxy stored it; returns its id. */
  traffic(host: string, path = "/app"): string {
    const id = String(this.nextRequest++);
    this.requests.push({ id, host, path, source: "INTERCEPT" });
    return id;
  }

  /** A finding made by someone else, by the user, or by the radar before its database was lost. */
  addFinding(
    host: string,
    reporter: string,
    hidden = false,
    dedupeKey?: string,
  ): string {
    const requestId = this.traffic(host);
    const id = String(this.nextFinding++);
    this.findings.push({
      id,
      title: "t",
      description: undefined,
      reporter,
      dedupeKey,
      requestId,
      host,
      hidden,
    });
    return id;
  }

  /** The user deletes the finding in Caido: its dedupe key is free again. */
  deleteFinding(dedupeKey: string): void {
    const i = this.findings.findIndex((f) => f.dedupeKey === dedupeKey);
    if (i >= 0) this.findings.splice(i, 1);
  }

  finding(dedupeKey: string): StoredFinding | undefined {
    return this.findings.find((f) => f.dedupeKey === dedupeKey);
  }

  /** Titles of the findings the radar made, in order. */
  titles(): string[] {
    return this.findings
      .filter((f) => f.reporter === "Hirdman Radar")
      .map((f) => f.title);
  }

  private request(id: string): StoredRequest | undefined {
    return this.requests.find((r) => r.id === id);
  }

  readonly sdk = {
    findings: {
      get: (input: GetFindingInput): Promise<Finding | undefined> => {
        if (typeof input !== "string") {
          return Promise.reject(new Error("the plugin asks by dedupe key"));
        }
        const key = input;
        this.calls.push(`findings.get ${key}`);
        this.duringGet(key);
        const e = this.failGet?.(key);
        if (e !== undefined) return Promise.reject(e);
        const f = this.finding(key);
        return Promise.resolve(f === undefined ? undefined : findingOf(f));
      },
      create: async (spec: FindingSpec): Promise<Finding> => {
        this.calls.push(`findings.create ${spec.dedupeKey ?? ""}`);
        await this.duringCreate(spec);
        const e = this.failCreate?.(spec.title);
        if (e !== undefined) throw e;
        const had =
          spec.dedupeKey === undefined
            ? undefined
            : this.finding(spec.dedupeKey);
        if (had !== undefined) return findingOf(had);
        const requestId = spec.request.getId();
        const r = this.request(requestId);
        if (r === undefined) throw new Error("the request is not stored");
        const f: StoredFinding = {
          id: String(this.nextFinding++),
          title: spec.title,
          description: spec.description,
          reporter: spec.reporter,
          dedupeKey: spec.dedupeKey,
          requestId,
          host: r.host,
          hidden: false,
        };
        this.findings.push(f);
        return findingOf(f);
      },
    },
    requests: {
      query: (): RequestsQuery => {
        let filter: string | undefined;
        let order = "";
        let first = Number.POSITIVE_INFINITY;
        const q = {
          filter: (f: string) => {
            filter = f;
            return q;
          },
          descending: (target: string, field: string) => {
            order = `${target}.${field} desc`;
            return q;
          },
          first: (n: number) => {
            first = n;
            return q;
          },
          execute: (): Promise<RequestsConnection> => {
            this.calls.push(
              `requests.query ${filter ?? ""} ${order} first ${String(first)}`,
            );
            this.duringQuery(filter ?? "");
            const e = this.failQuery?.(filter ?? "");
            if (e !== undefined) return Promise.reject(e);
            const matches = matcher(filter ?? "");
            const items = this.requests
              .filter(
                (r) =>
                  matches(r) &&
                  (this.queryShowsPluginRecords || r.source !== "PLUGIN"),
              )
              .reverse()
              .slice(0, first)
              .map((r) => ({ cursor: r.id, request: requestOf(r) }));
            return Promise.resolve({ items } as unknown as RequestsConnection);
          },
        };
        return q as unknown as RequestsQuery;
      },
      get: (id: ID) => {
        this.calls.push(`requests.get ${id}`);
        const e = this.failRequestGet?.(id);
        if (e !== undefined) return Promise.reject(e);
        const r = this.request(id);
        return Promise.resolve(
          r === undefined ? undefined : { request: requestOf(r) },
        );
      },
    },
    graphql: {
      execute: <T>(
        query: string,
        variables?: Record<string, unknown>,
      ): Promise<GraphQLResponse<T>> => {
        if (query.includes("createRequest")) {
          const input = variables?.["input"] as Record<string, unknown>;
          this.calls.push(`createRequest ${String(input["host"])}`);
          this.created.push(input);
          const id = String(this.nextRequest++);
          this.requests.push({
            id,
            host: String(input["host"]),
            path: String(input["path"]),
            source: String(input["source"]),
          });
          return Promise.resolve({
            data: { createRequest: { id, responseId: null } } as T,
          });
        }
        if (query.includes("findings(")) {
          const after = variables?.["after"];
          this.calls.push(
            `findings page ${typeof after === "string" ? after : "start"}`,
          );
          const start = typeof after === "string" ? Number(after) : 0;
          const nodes = this.findings
            .slice(start, start + this.pageSize)
            .map((f) => ({
              id: f.id,
              host: f.host,
              reporter: f.reporter,
              hidden: f.hidden,
            }));
          const end = start + nodes.length;
          const odd =
            start === 0
              ? Array.from({ length: this.oddNodes }, (_, i) => ({ id: i }))
              : [];
          return Promise.resolve({
            data: {
              findings: {
                pageInfo: {
                  hasNextPage: end < this.findings.length,
                  endCursor: String(end),
                },
                nodes: [...nodes, ...odd],
              },
            } as T,
          });
        }
        if (query.includes("projects")) {
          this.calls.push("projects");
          return Promise.resolve({
            data: { projects: [{ id: "a" }, { id: "b" }] } as T,
          });
        }
        return Promise.resolve({
          errors: [
            {
              message: "unknown query",
              locations: [],
              path: [],
              extensions: {},
            },
          ],
        });
      },
    },
  };
}
