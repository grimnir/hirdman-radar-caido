/* eslint-disable compat/compat -- tests run in Node */
import type {
  RequestSpec as CaidoRequestSpec,
  Finding,
  Project,
  Request,
  Response,
} from "caido:utils";
import type { RadarApi } from "shared";

import { META } from "../../../core/test/api/samples";
import { TestClock } from "../../../core/test/fakes/test-clock";
import type { BackendSDK } from "../../src/types";

import { useFetch } from "./caido-http";
import type { RequestSpec } from "./caido-utils";
import { FakeFindingsSdk } from "./fake-findings-sdk";
import { type Answer, FakeRequests } from "./fake-requests";
import { NodeDb } from "./node-db";

export const START = Date.parse("2026-11-29T12:00:00Z");

/** A request as it reached the radar server: method, path and query, and its body. */
interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: string | undefined;
  /** "send" through Caido, or "fetch" for the direct way. */
  readonly via: "send" | "fetch";
}

type Handler = (sent: Sent) => Promise<Answer> | Answer;

/** A JSON answer. */
export function json(body: unknown, status = 200): Answer {
  return {
    status,
    headers: { "Content-Type": ["application/json"] },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}

/** A promise a test settles by hand, as a request the server holds. */
export interface Gate<T> {
  readonly promise: Promise<T>;
  open(value: T): void;
}

export function gate<T>(): Gate<T> {
  let open: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/**
 * The radar server as the tests need it: /meta answers META, a POST of a job answers the next id of `jobIds`, a DELETE
 * of a job answers 200, a subdomain list answers `subdomains`, the latest scan 404. Polls go to `poll`, which a test
 * sets; a request no handler takes answers 500. Every request is logged in `sent`.
 */
class RadarServer {
  readonly sent: Sent[] = [];
  jobIds: string[] = ["job-1", "job-2", "job-3"];
  subdomains: unknown = { domain: "example.com", subdomains: [] };
  poll: (id: string, after: number) => Promise<Answer> | Answer = () =>
    json({ events: [], next: 0, done: true });
  /** Overrides any route; undefined lets the routes answer. */
  override: Handler | undefined;
  /** Requests it says yes to never get an answer, as a server that hangs. */
  hold: (s: Sent) => boolean = () => false;

  /** "METHOD /path?query" of every request, in order. */
  log(): string[] {
    return this.sent.map((s) => `${s.method} ${s.path}`);
  }

  async answer(s: Sent): Promise<Answer> {
    this.sent.push(s);
    if (this.hold(s)) return new Promise<Answer>(() => undefined);
    if (this.override !== undefined) return this.override(s);
    const path = s.path.split("?", 1)[0] ?? "";
    if (s.method === "GET" && path === "/api/v1/meta") return json(META);
    if (s.method === "POST" && path === "/api/v1/jobs") {
      return json({ job_id: this.jobIds.shift() ?? "job-x" });
    }
    const job = /^\/api\/v1\/jobs\/([^/?]+)$/.exec(path)?.[1];
    if (job !== undefined && s.method === "DELETE") return json({});
    if (job !== undefined && s.method === "GET") {
      const after = Number(/[?&]after=(\d+)/.exec(s.path)?.[1] ?? "0");
      return this.poll(job, after);
    }
    if (s.method === "GET" && path === "/api/v1/subdomains") {
      return json(this.subdomains);
    }
    if (s.method === "GET" && path === "/api/v1/domain/latest") {
      return json({ error: "not found" }, 404);
    }
    return json({ error: "unexpected" }, 500);
  }
}

function pathOf(url: string): string {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
}

type Callback = (sdk: unknown, ...args: unknown[]) => unknown;
/** What an API method's promise resolves to. */
type Answered<K extends keyof RadarApi> = RadarApi[K] extends (
  ...args: never[]
) => Promise<infer R>
  ? R
  : never;
type ResponseHandler = (sdk: unknown, req: Request, res: Response) => unknown;
// eslint-disable-next-line @typescript-eslint/no-restricted-types -- Caido gives null while no project is open
type ProjectHandler = (sdk: unknown, project: Project | null) => unknown;
type FindingHandler = (sdk: unknown, finding: Finding) => unknown;

/** The Caido host of a request or of a request spec. */
function hostOf(req: Request | CaidoRequestSpec): string {
  const r = req as unknown as { getHost?: () => string; url?: string };
  if (typeof r.getHost === "function") return r.getHost();
  return new URL(r.url ?? "").hostname;
}

/**
 * Caido as the whole plugin sees it: the current project and its findings and requests (FakeFindingsSdk), the radar
 * server behind sdk.requests.send and fetch (RadarServer), the plugin's database (NodeDb), the RPC and the events.
 */
export class FakeSdk {
  readonly clock = new TestClock(START);
  readonly server = new RadarServer();
  readonly caido: FakeFindingsSdk;
  readonly requests = new FakeRequests();
  readonly registered = new Map<string, Callback>();
  /** Every event sent to the page, in order. */
  readonly events: { readonly name: string; readonly payload: unknown }[] = [];
  /** Lines of the plugin logs: "log ..." and "error ...". */
  readonly logs: string[] = [];
  readonly names = new Map<string, string>();
  /** Hosts in each Caido scope, by scope id. */
  readonly scopes = new Map<string, Set<string>>();
  /** How many scope questions were asked, by host. */
  readonly scopeAsked = new Map<string, number>();
  /** Every scope id inScope was asked with, as given. */
  readonly scopeIdsSeen: unknown[] = [];
  /** The next this many scope questions throw, as Caido may while it is busy. */
  scopeFails = 0;
  /** sdk.projects.getCurrent() rejects while this is set. */
  currentFails = false;
  /** sdk.projects.getCurrent() never answers while this is set. */
  currentHangs = false;
  /** How many times sdk.projects.getCurrent() was called. */
  currentReads = 0;
  private heldRead: Gate<void> | undefined;
  private readonly responseHandlers: ResponseHandler[] = [];
  private readonly projectHandlers: ProjectHandler[] = [];
  private readonly findingHandlers: FindingHandler[] = [];

  constructor(
    current: string | undefined,
    readonly db: NodeDb = new NodeDb(),
  ) {
    this.caido = new FakeFindingsSdk(current);
    this.requests.serve((spec: RequestSpec) =>
      this.server.answer({
        method: spec.method,
        path: pathOf(spec.url),
        body: spec.body,
        via: "send",
      }),
    );
    useFetch(async (url, init) => {
      const body =
        init?.body === undefined ? undefined : await init.body.text();
      const a = await this.server.answer({
        method: init?.method ?? "GET",
        path: pathOf(url),
        body,
        via: "fetch",
      });
      const headers = new Headers();
      for (const [name, values] of Object.entries(a.headers ?? {})) {
        for (const v of values) headers.append(name, v);
      }
      return new Response(a.body ?? "", { status: a.status ?? 200, headers });
    });
  }

  /** Puts Node's fetch back; call after each test. */
  static restore(): void {
    useFetch(undefined);
  }

  get current(): string | undefined {
    return this.caido.current;
  }

  private project(id: string): Project {
    return {
      getId: () => id,
      getName: () => this.names.get(id) ?? id,
    } as unknown as Project;
  }

  /**
   * The user opens another project, and Caido does not call the backend's onProjectChange handler, as caido-cli 0.59
   * did live: sdk.projects.getCurrent() answers with the new project, nothing more.
   */
  selectProjectSilently(id: string | undefined): void {
    this.caido.current = id;
  }

  /**
   * The next sdk.projects.getCurrent() answers with the project open when it was called, but only once the gate opens:
   * a read that is under way while the user opens another project.
   */
  holdNextRead(): Gate<void> {
    const g = gate<void>();
    this.heldRead = g;
    return g;
  }

  private readCurrent(): Promise<Project | undefined> {
    this.currentReads++;
    if (this.currentHangs)
      return new Promise<Project | undefined>(() => undefined);
    if (this.currentFails) return Promise.reject(new Error("Caido is busy"));
    const id = this.caido.current;
    const answer = id === undefined ? undefined : this.project(id);
    const held = this.heldRead;
    this.heldRead = undefined;
    return held === undefined
      ? Promise.resolve(answer)
      : held.promise.then(() => answer);
  }

  /** The user opens another project in Caido. */
  async switchProject(id: string | undefined): Promise<void> {
    this.caido.current = id;
    for (const h of this.projectHandlers) {
      await h(this.sdk, id === undefined ? null : this.project(id));
    }
  }

  /** The proxy passes a response. */
  deliver(request: Request, response: Response): void {
    for (const h of this.responseHandlers) {
      void h(this.sdk, request, response);
    }
  }

  /** Caido made a finding, by any reporter. */
  async findingCreated(f: Finding): Promise<void> {
    for (const h of this.findingHandlers) await h(this.sdk, f);
  }

  /** Calls an API method as the page does, through what the plugin registered. */
  async call<K extends keyof RadarApi>(
    name: K,
    ...args: Parameters<RadarApi[K]>
  ): Promise<Answered<K>> {
    const cb = this.registered.get(name);
    if (cb === undefined) throw new Error(`${name} is not registered`);
    return (await cb(this.sdk, ...args)) as Answered<K>;
  }

  /** The payloads of one event, in order. */
  sentEvents<T>(name: string): T[] {
    return this.events
      .filter((e) => e.name === name)
      .map((e) => e.payload as T);
  }

  readonly sdk = {
    console: {
      log: (s: string) => this.logs.push(`log ${s}`),
      error: (s: string) => this.logs.push(`error ${s}`),
      warn: (s: string) => this.logs.push(`warn ${s}`),
      debug: (s: string) => this.logs.push(`debug ${s}`),
    },
    findings: {
      get: (input: string) => this.caido.sdk.findings.get(input),
      create: (
        spec: Parameters<FakeFindingsSdk["sdk"]["findings"]["create"]>[0],
      ) => this.caido.sdk.findings.create(spec),
    },
    requests: {
      send: (spec: unknown, options?: unknown) =>
        this.requests.send(spec, options as never),
      query: () => this.caido.sdk.requests.query(),
      get: (id: string) => this.caido.sdk.requests.get(id),
      inScope: (req: Request | CaidoRequestSpec, scopes?: string[]) => {
        const host = hostOf(req);
        this.scopeAsked.set(host, (this.scopeAsked.get(host) ?? 0) + 1);
        if (this.scopeFails > 0) {
          this.scopeFails--;
          throw new Error("Caido is busy");
        }
        const id = scopes?.[0];
        this.scopeIdsSeen.push(id);
        return id !== undefined && (this.scopes.get(id)?.has(host) ?? false);
      },
    },
    projects: {
      getCurrent: () => this.readCurrent(),
    },
    graphql: {
      // HTTP History colours, which the traffic hook reads and writes; the rest is the findings fake's.
      execute: <T>(query: string, variables?: Record<string, unknown>) => {
        if (query.includes("metadata { color }")) {
          return Promise.resolve({
            data: (query.includes("updateRequestMetadata")
              ? { updateRequestMetadata: { metadata: { color: "" } } }
              : { request: { metadata: { color: "" } } }) as T,
          });
        }
        return this.caido.sdk.graphql.execute<T>(query, variables);
      },
    },
    meta: {
      db: () => Promise.resolve(this.db),
      version: () => "0.3.0",
    },
    runtime: { version: "0.60.0" },
    api: {
      register: (name: string, cb: Callback) => {
        if (this.registered.has(name)) throw new Error(`${name} twice`);
        this.registered.set(name, cb);
      },
      send: (name: string, payload: unknown) => {
        this.events.push({ name, payload });
      },
    },
    events: {
      onInterceptResponse: (cb: ResponseHandler) => {
        this.responseHandlers.push(cb);
      },
      onProjectChange: (cb: ProjectHandler) => {
        this.projectHandlers.push(cb);
      },
      onFindingCreated: (cb: FindingHandler) => {
        this.findingHandlers.push(cb);
      },
    },
  };

  /** The SDK as the plugin's init takes it. */
  backend(): BackendSDK {
    return this.sdk as unknown as BackendSDK;
  }
}
