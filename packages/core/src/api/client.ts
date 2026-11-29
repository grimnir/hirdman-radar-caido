import { ApiException } from "./api-exception";
import { parseServerUrl } from "./connection";
import { MalformedAnswer, MalformedEvent } from "./errors";
import {
  type JobPage,
  type JobRequest,
  jobRequestJson,
  parseJobPage,
  parseSubdomainList,
  type SubdomainList,
} from "./jobs";
import { type JsonObject, obj, parseJson } from "./json";
import { type Meta, parseMeta } from "./meta";
import type { Reply } from "./reply";
import { parseSavedScan, type SavedScan } from "./saved-scan";
import {
  MAX_BODY,
  type SendRequest,
  TOO_LARGE_MESSAGE,
  type Transport,
  TransportError,
} from "./transport";

const META_TIMEOUT_MS = 15_000;
const SUBDOMAINS_TIMEOUT_MS = 75_000;
const LATEST_TIMEOUT_MS = 30_000;
const JOB_TIMEOUT_MS = 30_000;
const POLL_TIMEOUT_MS = 30_000;
// Job ids end up in URL paths, so only plain tokens are accepted.
const JOB_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** The contract allows 400 hosts per job with a key, 50 without. */
export const MAX_HOSTS = 400;
/** A larger list is not a discovery result; nothing of it is kept. */
export const MAX_SUBDOMAINS = 5000;

/** The radar server's /api/v1 as the plugin uses it. */
export interface Radar {
  meta(): Promise<Meta>;
  subdomains(domain: string, rescan: boolean): Promise<SubdomainList>;
  /**
   * The last stored scan of the domain no older than `maxAge` ("7d"), at no cost to the hourly limit; undefined
   * when the server has none (404).
   */
  latest(domain: string, maxAge: string): Promise<SavedScan | undefined>;
  /** Starts a server job and returns its id. */
  startJob(r: JobRequest): Promise<string>;
  /** Events after `after`; the server waits up to 20 s for a new one. */
  poll(jobId: string, after: number): Promise<JobPage>;
  /** Cancels a server job; a job that is already gone counts as cancelled. */
  deleteJob(jobId: string, timeoutMs: number): Promise<void>;
}

export interface RadarClientOptions {
  serverUrl: string;
  transport: Transport;
  version: string;
  projectId: string;
}

/** Form-encodes one query value the way Java's URLEncoder does: a space is "+", only `*-._` stay as they are. */
function encode(s: string): string {
  return encodeURIComponent(s)
    .replace(/%20/g, "+")
    .replace(
      /[!'()~]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
}

function jobPath(jobId: string): string {
  if (!JOB_ID.test(jobId)) {
    throw ApiException.malformed("bad job id");
  }
  return `/api/v1/jobs/${jobId}`;
}

/** Strict JSON only: JSON.parse refuses unquoted names, NaN, comments and data after the value. */
function object(r: Reply): JsonObject {
  try {
    return obj(parseJson(r.body), "answer");
  } catch (e) {
    throw asMalformed(e);
  }
}

function asMalformed(e: unknown): ApiException {
  if (e instanceof ApiException) return e;
  if (e instanceof MalformedAnswer || e instanceof MalformedEvent) {
    return ApiException.malformed(e.message, e);
  }
  throw e;
}

function parse<T>(r: Reply, read: (json: unknown) => T): T {
  const o = object(r);
  try {
    return read(o);
  } catch (e) {
    throw asMalformed(e);
  }
}

/** Radar API client; every request goes through the given transport and only to the configured server. */
export function radarClient(o: RadarClientOptions): Radar {
  const { origin } = parseServerUrl(o.serverUrl);
  const { transport, projectId } = o;

  async function send(
    method: SendRequest["method"],
    pathAndQuery: string,
    body: string | undefined,
    timeoutMs: number,
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      "User-Agent": `HirdmanRadarCaido/${o.version}`,
      Accept: "application/json",
      // Cloudflare in front of the server compresses; the transport inflates with a cap.
      "Accept-Encoding": "gzip",
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const req: SendRequest = {
      method,
      url: origin + pathAndQuery,
      headers,
      timeoutMs,
      projectId,
    };
    if (body !== undefined) req.body = body;
    let r: Reply;
    try {
      r = await transport.send(req);
    } catch (e) {
      if (!(e instanceof TransportError)) throw e;
      switch (e.failure) {
        case "too-large":
        case "unreadable":
          throw ApiException.malformed(e.message);
        case "altered":
          throw ApiException.blocked(e.message, "altered");
        case "blocked-private":
          throw ApiException.blocked(e.message, "private");
        case "blocked-host":
          throw ApiException.blocked(e.message, "host");
        default:
          throw ApiException.unreachable(e.message, e);
      }
    }
    if (r.status < 200 || r.status > 299) {
      throw ApiException.http(r);
    }
    if (r.body.length > MAX_BODY) {
      throw ApiException.malformed(TOO_LARGE_MESSAGE);
    }
    return r;
  }

  return {
    async meta() {
      const m = parse(
        await send("GET", "/api/v1/meta", undefined, META_TIMEOUT_MS),
        parseMeta,
      );
      const l = m.limits;
      if (
        l.maxHosts < 1 ||
        l.maxHosts > MAX_HOSTS ||
        !Number.isFinite(l.hostsPerSec) ||
        l.hostsPerSec <= 0
      ) {
        throw ApiException.malformed("limits in /meta out of range");
      }
      return m;
    },

    async subdomains(domain, rescan) {
      const query = `?domain=${encode(domain)}${rescan ? "&rescan=true" : ""}`;
      const list = parse(
        await send(
          "GET",
          `/api/v1/subdomains${query}`,
          undefined,
          SUBDOMAINS_TIMEOUT_MS,
        ),
        parseSubdomainList,
      );
      if (list.subdomains.length > MAX_SUBDOMAINS) {
        throw ApiException.malformed(`more than ${MAX_SUBDOMAINS} subdomains`);
      }
      return list;
    },

    async latest(domain, maxAge) {
      const query = `?domain=${encode(domain)}&max_age=${encode(maxAge)}`;
      try {
        return parse(
          await send(
            "GET",
            `/api/v1/domain/latest${query}`,
            undefined,
            LATEST_TIMEOUT_MS,
          ),
          parseSavedScan,
        );
      } catch (e) {
        // No stored scan within max_age; a server without the endpoint answers the same.
        if (
          e instanceof ApiException &&
          e.kind === "http" &&
          e.status === 404
        ) {
          return undefined;
        }
        throw e;
      }
    },

    async startJob(r) {
      const answer = object(
        await send("POST", "/api/v1/jobs", jobRequestJson(r), JOB_TIMEOUT_MS),
      );
      const id = answer["job_id"];
      if (typeof id !== "string" || !JOB_ID.test(id)) {
        throw ApiException.malformed("no usable job_id");
      }
      return id;
    },

    async poll(jobId, after) {
      return parse(
        await send(
          "GET",
          `${jobPath(jobId)}?after=${after}`,
          undefined,
          POLL_TIMEOUT_MS,
        ),
        parseJobPage,
      );
    },

    async deleteJob(jobId, timeoutMs) {
      try {
        await send("DELETE", jobPath(jobId), undefined, timeoutMs);
      } catch (e) {
        if (!(e instanceof ApiException) || e.status !== 404) throw e;
      }
    },
  };
}
