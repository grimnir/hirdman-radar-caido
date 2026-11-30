/* eslint-disable compat/compat -- tests run in Node */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

import {
  MAX_BODY,
  type Reply,
  type SendRequest,
  type Transport,
  TransportError,
  type TransportFailure,
} from "core";
import { afterEach, describe, expect, it } from "vitest";

import { TestClock } from "../../../core/test/fakes/test-clock";
import type { LeafTransport } from "../../src/caido/answer";
import { fetchTransport } from "../../src/caido/fetch-transport";
import { repeatedFailureLog } from "../../src/caido/logger";
import { guardedTransport } from "../../src/caido/radar-guard";
import { radarRouter } from "../../src/caido/radar-router";
import { sendTransport } from "../../src/caido/send-transport";
import { type FetchInit, useFetch } from "../fakes/caido-http";
import { FakeRequests } from "../fakes/fake-requests";

// Ports Java BurpTransportTest where it applies, and RepeatedFailureTest for the once-per-kind log.
// not ported: theCertificateIsVerifiedWhileTheSettingIsOn: Caido's send cannot check certificates (spike 1); the
//   setting sends through fetch instead, see "subdomains go through fetch ...".
// not ported: aRequestDroppedForCredentialsIsAlteredWhateverTheDropLooksLike, aFailureWithoutADropIsAnOrdinaryError,
//   aDropElsewhereDoesNotSpoilAnAnswerThatCame: Burp's own HTTP handler (OwnRequests) dropped such requests; Caido
//   calls no hook for a plugin's own requests (spike 4), so there is no drop to tell apart.

const SERVER = "https://scan.hirdman.pro";
const META = `${SERVER}/api/v1/meta`;
const JOBS = `${SERVER}/api/v1/jobs`;
const SUBDOMAINS = `${SERVER}/api/v1/subdomains?domain=example.com`;
const START = 1_700_000_000_000;

const OWN = {
  "User-Agent": "HirdmanRadarCaido/0.3.0",
  Accept: "application/json",
  "Accept-Encoding": "gzip",
};

function req(o: Partial<SendRequest> = {}): SendRequest {
  return {
    method: "GET",
    url: META,
    headers: { ...OWN },
    timeoutMs: 15_000,
    projectId: "p1",
    ...o,
  };
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

async function failureOf(p: Promise<unknown>): Promise<TransportError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(TransportError);
    return e as TransportError;
  }
  throw new Error("expected a TransportError");
}

async function failsWith(
  p: Promise<unknown>,
  failure: TransportFailure,
): Promise<TransportError> {
  const e = await failureOf(p);
  expect(e.failure, e.message).toBe(failure);
  return e;
}

/** Whether a promise settled yet, without awaiting it. */
function track<T>(p: Promise<T>): {
  settled: boolean;
  value?: T;
  error?: unknown;
} {
  const s: { settled: boolean; value?: T; error?: unknown } = {
    settled: false,
  };
  p.then(
    (v) => {
      s.settled = true;
      s.value = v;
    },
    (e: unknown) => {
      s.settled = true;
      s.error = e;
    },
  );
  return s;
}

interface Guarded {
  readonly transport: Transport;
  readonly warnings: string[];
  readonly privateAsked: string[];
  setPrivate(v: boolean | (() => boolean)): void;
}

function guard(inner: LeafTransport, serverUrl = SERVER): Guarded {
  const warnings: string[] = [];
  const privateAsked: string[] = [];
  let priv: () => boolean = () => false;
  const transport = guardedTransport({
    inner: () => inner,
    serverUrl: () => serverUrl,
    // eslint-disable-next-line @typescript-eslint/require-await -- the switch may need a load
    isPrivate: async (projectId) => {
      privateAsked.push(projectId);
      return priv();
    },
    warn: repeatedFailureLog((s) => warnings.push(s)),
  });
  return {
    transport,
    warnings,
    privateAsked,
    setPrivate(v) {
      priv = typeof v === "function" ? v : () => v;
    },
  };
}

function sendSetup(): {
  requests: FakeRequests;
  clock: TestClock;
  leaf: LeafTransport;
} & Guarded {
  const requests = new FakeRequests();
  const clock = new TestClock(START);
  const leaf = sendTransport({ requests }, clock);
  return { requests, clock, leaf, ...guard(leaf) };
}

interface Fetched {
  readonly url: string;
  readonly init: FetchInit | undefined;
}

/** A scripted fetch: each call takes the next step; every call is recorded. */
function scriptFetch(
  ...steps: ((url: string, init: FetchInit | undefined) => Promise<Response>)[]
): Fetched[] {
  const seen: Fetched[] = [];
  useFetch((url, init) => {
    seen.push({ url, init });
    const step = steps.shift();
    if (step === undefined) {
      return Promise.reject(new TypeError("no answer scripted"));
    }
    return step(url, init);
  });
  return seen;
}

const answer =
  (body: string | Uint8Array, init: ResponseInit = {}) =>
  (): Promise<Response> =>
    Promise.resolve(new Response(body, init));

const refused = (): Promise<Response> =>
  Promise.reject(new TypeError("fetch failed: connect ECONNREFUSED"));

/** Never answers; rejects as a fetch does when its signal aborts. */
const hangs = (_url: string, init: FetchInit | undefined): Promise<Response> =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted.", "AbortError"));
    });
  });

afterEach(() => {
  useFetch(undefined);
});

describe("send transport", () => {
  it("every send passes save false and plugins false", async () => {
    const s = sendSetup();
    s.requests.answer({ body: "{}" }).answer({ status: 202, body: "{}" });
    s.requests.fail(new Error("Failed to send request: connection refused"));
    await s.transport.send(req());
    await s.transport.send(
      req({
        method: "POST",
        url: JOBS,
        headers: { ...OWN, "Content-Type": "application/json" },
        body: "{}",
      }),
    );
    await failsWith(s.transport.send(req()), "network");
    expect(s.requests.calls).toHaveLength(3);
    for (const c of s.requests.calls) {
      expect(c.options).toEqual({ save: false, plugins: false });
    }
  });

  it("sends method headers and body through Caido", async () => {
    const s = sendSetup();
    s.requests.answer({
      status: 202,
      headers: {
        "Content-Type": ["application/json"],
        "X-Seen": ["1"],
        "x-seen": ["2"],
      },
      body: '{"job_id":"j1"}',
    });
    const headers = {
      "Content-Type": "application/json",
      "User-Agent": "HirdmanRadarCaido/0.3.0",
    };
    const r = await s.transport.send(
      req({
        method: "POST",
        url: JOBS,
        headers,
        body: '{"domain":"example.com"}',
        timeoutMs: 30_000,
      }),
    );
    const spec = s.requests.calls[0]!.spec;
    expect(spec.url).toBe(JOBS);
    expect(spec.method).toBe("POST");
    expect(spec.headers).toEqual({
      "Content-Type": ["application/json"],
      "User-Agent": ["HirdmanRadarCaido/0.3.0"],
    });
    expect(spec.body).toBe('{"domain":"example.com"}');
    expect(r).toEqual<Reply>({
      status: 202,
      headers: { "content-type": "application/json", "x-seen": "1" },
      body: '{"job_id":"j1"}',
    });
  });

  it("a repeated header keeps its first value", async () => {
    const s = sendSetup();
    s.requests.answer({ status: 429, headers: { "Retry-After": ["7", "9"] } });
    const r = await s.transport.send(req());
    expect(r.headers["retry-after"]).toBe("7");
    expect(r.body).toBe("");
  });

  it("get sends no body", async () => {
    const s = sendSetup();
    s.requests.answer({ body: "{}" });
    await s.transport.send(req());
    const spec = s.requests.calls[0]!.spec;
    expect(spec.method).toBe("GET");
    expect(spec.body).toBeUndefined();
  });

  it("no response is no answer", async () => {
    const s = sendSetup();
    s.requests.noResponse();
    const e = await failsWith(s.transport.send(req()), "network");
    expect(e.message).toBe("No response from scan.hirdman.pro");
  });

  it("a Caido error is no answer", async () => {
    const s = sendSetup();
    s.requests.fail(new Error("Failed to send request: network down"));
    const e = await failsWith(s.transport.send(req()), "network");
    expect(e.message).toBe(
      "No response from scan.hirdman.pro: Failed to send request: network down",
    );
  });

  it("Caido's own 30 second cutoff is a timeout", async () => {
    // Spike 1b: send rejects after 30 s with this text whatever its timeouts say.
    const s = sendSetup();
    s.requests.fail(
      new Error("Failed to send request: OperationFailed(Timeout)"),
    );
    await failsWith(s.transport.send(req({ timeoutMs: 75_000 })), "timeout");
  });

  it("timeout fires at the requested time even when Caido never answers", async () => {
    const s = sendSetup();
    s.requests.hang();
    const p = track(s.transport.send(req({ timeoutMs: 30_000 })));
    // Lets the guard read the Private switch and the send start.
    await s.clock.advance(0);
    await s.clock.advance(29_999);
    expect(p.settled).toBe(false);
    await s.clock.advance(1);
    expect(p.settled).toBe(true);
    expect(p.error).toBeInstanceOf(TransportError);
    const e = p.error as TransportError;
    expect(e.failure).toBe("timeout");
    expect(e.message).toBe("No response from scan.hirdman.pro within 30 s");
  });

  it("an answer that comes in time is not spoiled by the timer", async () => {
    // The timer's sleep is cancelled once Caido answers, so nothing is left waiting on the clock.
    const clock = new TestClock(START);
    const signals: (AbortSignal | undefined)[] = [];
    const spied = {
      now: () => clock.now(),
      sleep: (ms: number, signal?: AbortSignal) => {
        signals.push(signal);
        return clock.sleep(ms, signal);
      },
    };
    const requests = new FakeRequests().answer({ body: "{}" });
    const g = guard(sendTransport({ requests }, spied));
    const r = await g.transport.send(req({ timeoutMs: 1000 }));
    expect(r.status).toBe(200);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it("an answer over the cap is refused before it becomes text", async () => {
    const s = sendSetup();
    // Not UTF-8: decoding it would be unreadable, so too-large proves the size came first.
    s.requests.answer({ body: new Uint8Array(MAX_BODY + 1).fill(0xff) });
    const e = await failsWith(s.transport.send(req()), "too-large");
    expect(e.message).toBe("answer larger than 8 MB");
  });

  it("a request sent as asked passes", async () => {
    const s = sendSetup();
    s.requests.answer({
      status: 202,
      body: '{"job_id":"j1"}',
      sent: {
        Host: ["scan.hirdman.pro"],
        "User-Agent": ["HirdmanRadarCaido/0.3.0"],
        Accept: ["application/json"],
        "Accept-Encoding": ["gzip"],
        "Content-Type": ["application/json"],
        "Content-Length": ["22"],
        Connection: ["close"],
      },
    });
    const r = await s.transport.send(
      req({
        method: "POST",
        url: JOBS,
        headers: { ...OWN, "Content-Type": "application/json" },
        body: '{"domain":"example.com"}',
      }),
    );
    expect(r.status).toBe(202);
    expect(s.warnings).toEqual([]);
  });

  it("an answer whose request gained a Cookie is refused", async () => {
    const s = sendSetup();
    const sent = {
      Host: ["scan.hirdman.pro"],
      ...Object.fromEntries(Object.entries(OWN).map(([k, v]) => [k, [v]])),
      cookie: ["session=abc"],
      "X-Forwarded-For": ["10.0.0.1"],
      Authorization: ["Bearer t"],
    };
    s.requests.answer({ body: "{}", sent }).answer({ body: "{}", sent });
    const expected =
      "Caido added credentials to the radar request (cookie, Authorization). " +
      "Exclude the radar server from Caido's rules that change requests.";
    const e = await failsWith(s.transport.send(req()), "altered");
    expect(e.message).toBe(expected);
    await failsWith(s.transport.send(req()), "altered");
    expect(s.warnings).toEqual([`Hirdman Radar: ${expected}`]);
  });

  it("an altered request is refused whatever its answer", async () => {
    // Caido reported the request it sent: its credentials stop the job, even when the answer fails on its own.
    const sent = {
      Host: ["scan.hirdman.pro"],
      ...Object.fromEntries(Object.entries(OWN).map(([k, v]) => [k, [v]])),
      Cookie: ["session=abc"],
    };
    const expected =
      "Caido added credentials to the radar request (Cookie). " +
      "Exclude the radar server from Caido's rules that change requests.";
    const s = sendSetup();
    // Cut short, as after a 5 s pause in the body (spike 1b).
    s.requests.answer({ headers: { "Content-Length": ["2"] }, body: "", sent });
    // Too large.
    s.requests.answer({ body: new Uint8Array(MAX_BODY + 1), sent });
    // Not UTF-8.
    s.requests.answer({ body: Uint8Array.of(0x7b, 0xff, 0x7d), sent });
    // An encoding that was not asked for.
    s.requests.answer({
      headers: { "Content-Encoding": ["br"] },
      body: "x",
      sent,
    });
    // A sent request without a response, which the SDK's types say cannot happen.
    s.requests.noResponse(sent);
    for (let i = 0; i < 5; i++) {
      const e = await failsWith(s.transport.send(req()), "altered");
      expect(e.message).toBe(expected);
    }
    expect(s.requests.calls).toHaveLength(5);
    expect(s.warnings).toEqual([`Hirdman Radar: ${expected}`]);
  });

  it("token like header names count as credentials", async () => {
    for (const name of [
      "X-API-Key",
      "X-Auth-Token",
      "X-CSRF-Token",
      "X-Session-Id",
      "Proxy-Authorization",
      "X-Client-Secret",
    ]) {
      const s = sendSetup();
      s.requests.answer({
        body: "{}",
        sent: { Host: ["scan.hirdman.pro"], [name]: ["v"] },
      });
      const e = await failsWith(s.transport.send(req()), "altered");
      expect(e.message).toMatch(
        new RegExp(
          `^Caido added credentials to the radar request \\(${name}\\)\\.`,
        ),
      );
    }
  });

  it("other added headers are logged once and the request goes on", async () => {
    // Bug bounty programmes often ask for a marker header on all traffic; that must not stop the plugin.
    const s = sendSetup();
    const sent = {
      Host: ["scan.hirdman.pro"],
      "User-Agent": ["HirdmanRadarCaido/0.3.0"],
      Accept: ["application/json"],
      "Content-Type": ["application/json"],
      "Content-Length": ["22"],
      Connection: ["close"],
      "X-HackerOne-Research": ["someone"],
      "Accept-Encoding": ["gzip"],
    };
    s.requests
      .answer({ status: 202, body: '{"job_id":"j1"}', sent })
      .answer({ status: 202, body: '{"job_id":"j1"}', sent });
    const post = req({
      method: "POST",
      url: JOBS,
      headers: {
        "User-Agent": "HirdmanRadarCaido/0.3.0",
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: "{}",
      timeoutMs: 30_000,
    });
    expect((await s.transport.send(post)).status).toBe(202);
    expect((await s.transport.send(post)).status).toBe(202);
    expect(s.warnings).toEqual([
      "Hirdman Radar: Caido added headers to the radar request (X-HackerOne-Research, Accept-Encoding). They are sent to the radar server too.",
    ]);
  });

  it("http2 pseudo headers are not added", async () => {
    const s = sendSetup();
    s.requests.answer({
      body: "{}",
      sent: { ":authority": ["scan.hirdman.pro"], ":method": ["GET"] },
    });
    expect((await s.transport.send(req())).status).toBe(200);
    expect(s.warnings).toEqual([]);
  });

  it("the accept encoding the client sends is not an added header", async () => {
    const s = sendSetup();
    s.requests.answer({ body: "{}" });
    await s.transport.send(req());
    expect(s.warnings).toEqual([]);
  });

  it("the body is read as utf8 whatever Caido thinks of its charset", async () => {
    const s = sendSetup();
    s.requests.answer({
      headers: { "Content-Type": ["application/json; charset=iso-8859-1"] },
      body: '{"name":"Яндекс Почта"}',
    });
    expect((await s.transport.send(req())).body).toBe(
      '{"name":"Яндекс Почта"}',
    );
  });

  // not ported: aGzipAnswerIsInflated, aGzipBombIsTooLarge (the gzip part): Caido inflates, the transport does not.
  // The two tests below keep what is left of them with Caido's inputs.

  it("an answer Caido inflated is read as plain text", async () => {
    // Caido's send inflates gzip itself, drops Content-Encoding and sets Content-Length (spike 1). Java's gzip
    // bytes themselves go through fetch in "a gzip answer is read and the headers are the server's".
    const s = sendSetup();
    const body = enc('{"name":"Яндекс Почта"}');
    s.requests.answer({
      headers: { "Content-Length": [String(body.length)] },
      body,
      sent: {},
    });
    expect((await s.transport.send(req())).body).toBe(
      '{"name":"Яндекс Почта"}',
    );
  });

  it("a body over the cap is too large", async () => {
    // Caido hands a bomb over inflated (spike 1), so the bytes over the cap are the inflated ones.
    const s = sendSetup();
    s.requests.answer({ body: new Uint8Array(MAX_BODY + 1), sent: {} });
    await failsWith(s.transport.send(req()), "too-large");
  });

  it("an unknown encoding is unreadable", async () => {
    // The second half of Java's aGzipBombIsTooLargeAndAnUnknownEncodingIsUnreadable, with its inputs.
    const s = sendSetup();
    s.requests.answer({
      headers: { "Content-Encoding": ["br"] },
      body: "x",
      sent: {},
    });
    await failsWith(s.transport.send(req()), "unreadable");
  });

  it("a failure that is not a TransportError escapes as it is", async () => {
    // A bug in the reader or in Caido's API must not look like an unreachable server that is retried.
    const bug = new TypeError("getCode is not a function");
    const s = sendSetup();
    s.requests.unreadableResponse(bug, { Host: ["scan.hirdman.pro"] });
    await expect(s.transport.send(req())).rejects.toBe(bug);
    const sent = { Host: ["scan.hirdman.pro"], Cookie: ["session=abc"] };
    s.requests.unreadableResponse(bug, sent);
    await expect(s.transport.send(req())).rejects.toBe(bug);
  });

  it("an answer Caido already inflated has no encoding header and is plain", async () => {
    const s = sendSetup();
    s.requests.answer({
      headers: { "Content-Type": ["application/json"] },
      body: "{}",
    });
    expect((await s.transport.send(req())).body).toBe("{}");
  });

  it("a body shorter than Content-Length is a failed answer", async () => {
    // Spike 1b: a pause of 5 s in the body gives success with an empty body and the server's Content-Length.
    const s = sendSetup();
    s.requests.answer({ headers: { "Content-Length": ["2"] }, body: "" });
    const e = await failsWith(s.transport.send(req()), "network");
    expect(e.message).toBe("The answer from scan.hirdman.pro was cut short");
    s.requests.answer({ headers: { "content-length": ["10"] }, body: "{}" });
    await failsWith(s.transport.send(req()), "network");
    s.requests.answer({ headers: { "Content-Length": ["2"] } });
    await failsWith(s.transport.send(req()), "network");
    s.requests.answer({ headers: { "Content-Length": ["2"] }, body: "{}" });
    expect((await s.transport.send(req())).body).toBe("{}");
  });

  it("a redirect is an answer and is not followed", async () => {
    const s = sendSetup();
    s.requests.answer({
      status: 302,
      headers: { Location: ["https://example.org/"] },
    });
    const r = await s.transport.send(req());
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe("https://example.org/");
    expect(s.requests.calls).toHaveLength(1);
  });
});

describe("guard", () => {
  it("nothing is sent while the project is off", async () => {
    const s = sendSetup();
    s.setPrivate(true);
    const e = await failsWith(s.transport.send(req()), "blocked-private");
    expect(e.message).toBe(
      "Private project: nothing is sent to the radar server",
    );
    expect(s.privateAsked).toEqual(["p1"]);
    expect(s.requests.calls).toEqual([]);
  });

  it("Private blocks both transports before any call", async () => {
    const s = sendSetup();
    s.setPrivate(true);
    const seen = scriptFetch(answer("{}"));
    const f = guard(fetchTransport(new TestClock(START)));
    f.setPrivate(true);
    const router = radarRouter({
      send: s.transport,
      fetch: f.transport,
      direct: () => false,
    });
    for (const t of [s.transport, f.transport, router]) {
      await failsWith(t.send(req()), "blocked-private");
      await failsWith(
        t.send(req({ url: SUBDOMAINS, timeoutMs: 75_000 })),
        "blocked-private",
      );
    }
    expect(s.requests.calls).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("a Private switch that cannot be read blocks", async () => {
    const requests = new FakeRequests().answer({ body: "{}" });
    const t = guardedTransport({
      inner: () => sendTransport({ requests }, new TestClock(START)),
      serverUrl: () => SERVER,
      isPrivate: () => Promise.reject(new Error("database is locked")),
      warn: () => {},
    });
    await failsWith(t.send(req()), "blocked-private");
    expect(requests.calls).toEqual([]);
  });

  it("only the Server URL origin is allowed", async () => {
    const s = sendSetup();
    for (const url of [
      "https://scan.hirdman.pro.example.org/api/v1/meta",
      "http://scan.hirdman.pro/api/v1/meta",
      "https://scan.hirdman.pro:8443/api/v1/meta",
      "https://scan.hirdman.pro@example.org/api/v1/meta",
      "https://example.org/api/v1/meta",
      "https://scan.hirdman.pro",
      "https://scan.hirdman.pro/api/v1/meta?q=a b",
    ]) {
      await failsWith(s.transport.send(req({ url })), "blocked-host");
    }
    expect(s.requests.calls).toEqual([]);
    s.requests.answer({ body: "{}" });
    expect((await s.transport.send(req())).status).toBe(200);
  });

  it("a Server URL with a port allows only that port", async () => {
    const requests = new FakeRequests().answer({ body: "{}" });
    const g = guard(
      sendTransport({ requests }, new TestClock(START)),
      "https://scan.example.org:8443/",
    );
    await failsWith(
      g.transport.send(req({ url: "https://scan.example.org/api/v1/meta" })),
      "blocked-host",
    );
    const r = await g.transport.send(
      req({ url: "https://scan.example.org:8443/api/v1/meta" }),
    );
    expect(r.status).toBe(200);
  });

  it("a Server URL that does not parse blocks every request", async () => {
    const requests = new FakeRequests().answer({ body: "{}" });
    const g = guard(
      sendTransport({ requests }, new TestClock(START)),
      "ftp://scan.example.org",
    );
    await failsWith(
      g.transport.send(req({ url: "ftp://scan.example.org/api/v1/meta" })),
      "blocked-host",
    );
    expect(requests.calls).toEqual([]);
  });

  it("a header outside the allowed four is a programming error", async () => {
    const s = sendSetup();
    for (const name of ["X-API-Key", "Cookie", "Authorization", "X-Extra"]) {
      await expect(
        s.transport.send(req({ headers: { ...OWN, [name]: "v" } })),
      ).rejects.toThrow(`radar request header not allowed: ${name}`);
    }
    await expect(
      s.transport.send(req({ headers: { ...OWN, "X-Extra": "v" } })),
    ).rejects.not.toBeInstanceOf(TransportError);
    expect(s.requests.calls).toEqual([]);
    s.requests.answer({ body: "{}" });
    await s.transport.send(
      req({
        headers: {
          "user-agent": "HirdmanRadarCaido/0.3.0",
          ACCEPT: "application/json",
          "accept-encoding": "gzip",
          "Content-Type": "application/json",
        },
      }),
    );
    expect(s.requests.calls).toHaveLength(1);
  });

  it("the answer the guard returns carries only status headers and body", async () => {
    const s = sendSetup();
    s.requests.answer({ body: "{}" });
    const r = await s.transport.send(req());
    expect(Object.keys(r).sort()).toEqual(["body", "headers", "status"]);
  });
});

describe("fetch transport", () => {
  it("fetch transport uses manual redirects and the abort signal", async () => {
    const clock = new TestClock(START);
    const seen = scriptFetch(
      answer("{}", { status: 202 }),
      answer("", {
        status: 302,
        headers: { Location: "https://example.org/" },
      }),
      hangs,
    );
    const t = fetchTransport(clock);
    const r = await t.send(
      req({
        method: "POST",
        url: JOBS,
        headers: { ...OWN, "Content-Type": "application/json" },
        body: '{"domain":"example.com"}',
      }),
    );
    expect(r.status).toBe(202);
    const first = seen[0]!;
    expect(first.url).toBe(JOBS);
    expect(first.init?.method).toBe("POST");
    expect(first.init?.redirect).toBe("manual");
    expect(first.init?.headers).toEqual({
      ...OWN,
      "Content-Type": "application/json",
    });
    expect(first.init?.body).toBeInstanceOf(Blob);
    expect(await first.init?.body?.text()).toBe('{"domain":"example.com"}');
    expect(first.init?.signal).toBeInstanceOf(AbortSignal);
    expect(first.init?.signal?.aborted).toBe(false);

    const redirect = await t.send(req());
    expect(redirect.status).toBe(302);
    expect(redirect.headers.location).toBe("https://example.org/");
    expect(seen[1]!.init?.body).toBeUndefined();

    const p = track(t.send(req({ url: SUBDOMAINS, timeoutMs: 75_000 })));
    await clock.advance(74_999);
    expect(p.settled).toBe(false);
    expect(seen[2]!.init?.signal?.aborted).toBe(false);
    await clock.advance(1);
    expect(seen[2]!.init?.signal?.aborted).toBe(true);
    expect(p.settled).toBe(true);
    const e = p.error as TransportError;
    expect(e).toBeInstanceOf(TransportError);
    expect(e.failure).toBe("timeout");
    expect(e.message).toBe("No response from scan.hirdman.pro within 75 s");
  });

  it("the timeout fires even when the runtime ignores the signal", async () => {
    const clock = new TestClock(START);
    scriptFetch(() => new Promise<Response>(() => {}));
    const p = track(fetchTransport(clock).send(req({ timeoutMs: 1000 })));
    await clock.advance(1000);
    expect((p.error as TransportError).failure).toBe("timeout");
  });

  it("a body that does not come in time is a timeout", async () => {
    const clock = new TestClock(START);
    scriptFetch((_url, init) => {
      const r = new Response("{}");
      Object.defineProperty(r, "arrayBuffer", {
        value: () =>
          new Promise<ArrayBuffer>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      });
      return Promise.resolve(r);
    });
    const p = track(fetchTransport(clock).send(req({ timeoutMs: 1000 })));
    await clock.advance(1000);
    expect((p.error as TransportError).failure).toBe("timeout");
  });

  it("a refusal is no answer and an abort that was not the timer is a timeout", async () => {
    // Caido rejects an aborted fetch with a DOMException that is no Error (spike 1c).
    scriptFetch(refused, () =>
      Promise.reject(new DOMException("aborted", "AbortError")),
    );
    const t = fetchTransport(new TestClock(START));
    const e = await failsWith(t.send(req()), "network");
    expect(e.message).toBe(
      "No response from scan.hirdman.pro: fetch failed: connect ECONNREFUSED",
    );
    await failsWith(t.send(req()), "timeout");
  });

  it("bodies over 8 MB are refused", async () => {
    const big = new Uint8Array(MAX_BODY + 1).fill(0x61);
    // Declared too large: refused before the body is read.
    let read = false;
    scriptFetch(() => {
      const r = new Response("{}", {
        headers: { "Content-Length": String(MAX_BODY + 1) },
      });
      Object.defineProperty(r, "arrayBuffer", {
        value: () => {
          read = true;
          return Promise.resolve(new ArrayBuffer(0));
        },
      });
      return Promise.resolve(r);
    }, answer(big));
    const t = fetchTransport(new TestClock(START));
    const e = await failsWith(t.send(req()), "too-large");
    expect(e.message).toBe("answer larger than 8 MB");
    expect(read).toBe(false);
    await failsWith(t.send(req()), "too-large");
    // The scripted Response does not inflate; Caido's fetch does, so the inflated size is what counts.
    const s = sendSetup();
    s.requests.answer({ body: big });
    await failsWith(s.transport.send(req()), "too-large");
  });

  it("a body shorter than Content-Length is a failed answer through fetch too", async () => {
    scriptFetch(
      () => {
        const r = new Response("", { headers: { "Content-Length": "2" } });
        return Promise.resolve(r);
      },
      // fetch inflates gzip and keeps Content-Encoding and the wire length: no comparison then.
      answer('{"a":1}', {
        headers: { "Content-Encoding": "gzip", "Content-Length": "3" },
      }),
    );
    const t = fetchTransport(new TestClock(START));
    await failsWith(t.send(req()), "network");
    expect((await t.send(req())).body).toBe('{"a":1}');
  });

  it("an answer reached through a redirect the runtime followed is not used", async () => {
    scriptFetch(() => {
      const r = new Response("{}");
      Object.defineProperty(r, "redirected", { value: true });
      return Promise.resolve(r);
    });
    await failsWith(
      fetchTransport(new TestClock(START)).send(req()),
      "blocked-host",
    );
  });

  it("an unknown encoding is unreadable", async () => {
    scriptFetch(answer("x", { headers: { "Content-Encoding": "br" } }));
    await failsWith(
      fetchTransport(new TestClock(START)).send(req()),
      "unreadable",
    );
  });
});

/** The router over a guarded send (scripted Caido) and a guarded fetch (the caido:http stand-in). */
function routed(
  direct = false,
  serverUrl = SERVER,
): {
  router: Transport;
  requests: FakeRequests;
  clock: TestClock;
  sendGuard: Guarded;
  fetchGuard: Guarded;
  setDirect(v: boolean): void;
} {
  const requests = new FakeRequests();
  const clock = new TestClock(START);
  const sendGuard = guard(sendTransport({ requests }, clock), serverUrl);
  const fetchGuard = guard(fetchTransport(clock), serverUrl);
  let d = direct;
  const router = radarRouter({
    send: sendGuard.transport,
    fetch: fetchGuard.transport,
    direct: () => d,
  });
  return {
    router,
    requests,
    clock,
    sendGuard,
    fetchGuard,
    setDirect(v) {
      d = v;
    },
  };
}

const subdomains = (): SendRequest =>
  req({ url: SUBDOMAINS, timeoutMs: 75_000 });

describe("routing", () => {
  it("subdomains go through fetch and fall back to send only when fetch got no answer", async () => {
    // Fetch refused: one send.
    let r = routed();
    let seen = scriptFetch(refused);
    r.requests.answer({ body: '{"subdomains":[]}' });
    expect((await r.router.send(subdomains())).body).toBe('{"subdomains":[]}');
    expect(seen).toHaveLength(1);
    expect(r.requests.calls).toHaveLength(1);
    expect(r.requests.calls[0]!.spec.url).toBe(SUBDOMAINS);

    // Fetch timeout: no send.
    r = routed();
    seen = scriptFetch(hangs);
    const p = track(r.router.send(subdomains()));
    await r.clock.advance(0);
    await r.clock.advance(75_000);
    expect((p.error as TransportError).failure).toBe("timeout");
    expect(r.requests.calls).toEqual([]);

    // Fetch cancelled: no send.
    r = routed();
    scriptFetch(() =>
      Promise.reject(new DOMException("aborted", "AbortError")),
    );
    await failureOf(r.router.send(subdomains()));
    expect(r.requests.calls).toEqual([]);

    // An HTTP 5xx from fetch is an answer: no send.
    r = routed();
    scriptFetch(answer("busy", { status: 503 }));
    expect((await r.router.send(subdomains())).status).toBe(503);
    expect(r.requests.calls).toEqual([]);

    // Answer headers came, then the body was cut short: final, no send.
    r = routed();
    scriptFetch(answer("", { headers: { "Content-Length": "2" } }));
    r.requests.answer({ body: "{}" });
    await failsWith(r.router.send(subdomains()), "network");
    expect(r.requests.calls).toEqual([]);

    // Too large, unreadable or redirected elsewhere: no send.
    for (const step of [
      answer("x", { headers: { "Content-Encoding": "br" } }),
      answer(new Uint8Array(MAX_BODY + 1)),
    ]) {
      r = routed();
      scriptFetch(step);
      await failureOf(r.router.send(subdomains()));
      expect(r.requests.calls).toEqual([]);
    }

    // The direct setting on: no send.
    r = routed(true);
    scriptFetch(refused);
    await failsWith(r.router.send(subdomains()), "network");
    expect(r.requests.calls).toEqual([]);

    // Fetch answered: no send.
    r = routed();
    seen = scriptFetch(answer('{"subdomains":[]}'));
    expect((await r.router.send(subdomains())).status).toBe(200);
    expect(r.requests.calls).toEqual([]);
  });

  it("a fetch failure after the answer headers never falls back to send", async () => {
    const cutShort = (): Promise<Response> =>
      Promise.resolve(
        new Response("{", { headers: { "Content-Length": "9" } }),
      );
    const bodyFails = (): Promise<Response> => {
      const r = new Response("{}");
      Object.defineProperty(r, "arrayBuffer", {
        value: () => Promise.reject(new TypeError("terminated")),
      });
      return Promise.resolve(r);
    };
    const notUtf8 = answer(Uint8Array.of(0x7b, 0xff, 0x7d));
    for (const [step, failure] of [
      [cutShort, "network"],
      [bodyFails, "network"],
      [notUtf8, "unreadable"],
    ] as const) {
      const r = routed();
      const seen = scriptFetch(step);
      r.requests.answer({ body: "{}" });
      await failsWith(r.router.send(subdomains()), failure);
      expect(seen).toHaveLength(1);
      expect(r.requests.calls).toEqual([]);
    }
  });

  it("other paths never use fetch unless the setting is on", async () => {
    const r = routed();
    const seen = scriptFetch(answer("{}"), answer("{}"), answer("{}"));
    for (const url of [
      META,
      `${SERVER}/api/v1/domain/latest?domain=example.com&max_age=7d`,
      `${SERVER}/api/v1/subdomains/extra`,
      `${SERVER}/api/v1/subdomainsx?domain=example.com`,
      `${SERVER}/api/v1/jobs/j1?after=0`,
    ]) {
      r.requests.answer({ body: "{}" });
      await r.router.send(req({ url }));
    }
    r.requests.answer({ status: 202, body: "{}" });
    await r.router.send(
      req({
        method: "POST",
        url: JOBS,
        headers: { ...OWN, "Content-Type": "application/json" },
        body: "{}",
      }),
    );
    // Only a GET of the list counts.
    r.requests.answer({ body: "{}" });
    await r.router.send(req({ method: "DELETE", url: SUBDOMAINS }));
    expect(seen).toEqual([]);
    expect(r.requests.calls).toHaveLength(7);

    r.setDirect(true);
    await r.router.send(req());
    await r.router.send(
      req({
        method: "POST",
        url: JOBS,
        headers: { ...OWN, "Content-Type": "application/json" },
        body: "{}",
      }),
    );
    await r.router.send(subdomains());
    expect(seen.map((s) => s.url)).toEqual([META, JOBS, SUBDOMAINS]);
    expect(r.requests.calls).toHaveLength(7);
  });

  it("the guard runs before each attempt", async () => {
    const r = routed();
    scriptFetch(refused);
    let asked = 0;
    // Private comes on between the fetch and its fallback.
    r.fetchGuard.setPrivate(() => asked++ > 0);
    r.sendGuard.setPrivate(() => asked++ > 0);
    r.requests.answer({ body: "{}" });
    await failsWith(r.router.send(subdomains()), "blocked-private");
    expect(r.fetchGuard.privateAsked).toEqual(["p1"]);
    expect(r.sendGuard.privateAsked).toEqual(["p1"]);
    expect(r.requests.calls).toEqual([]);
  });
});

describe("fetch transport on a real socket", () => {
  // The fetch behind "caido:http" is Node's own here (test/fakes/caido-http.ts).
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (s) =>
          new Promise<void>((resolve) => {
            s.closeAllConnections();
            s.close(() => resolve());
          }),
      ),
    );
  });

  async function serve(
    handler: Parameters<typeof createServer>[1],
  ): Promise<{ base: string; hits: string[] }> {
    const hits: string[] = [];
    const server = createServer((rq, rs) => {
      hits.push(rq.url ?? "");
      handler?.(rq, rs);
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    return { base: `http://127.0.0.1:${port}`, hits };
  }

  async function freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
  }

  it("a refused port is no answer", async () => {
    const port = await freePort();
    const t = fetchTransport(new TestClock(START));
    const e = await failsWith(
      t.send(req({ url: `http://127.0.0.1:${port}/api/v1/meta` })),
      "network",
    );
    expect(e.message).toMatch(/^No response from 127\.0\.0\.1:/);
  });

  it("a connection closed mid answer is no answer", async () => {
    const { base } = await serve((_rq, rs) => {
      rs.writeHead(200, { "Content-Length": "100" });
      rs.write('{"subdomains":[');
      setTimeout(() => rs.socket?.destroy(), 20);
    });
    const t = fetchTransport(new TestClock(START));
    await failsWith(t.send(req({ url: `${base}/api/v1/meta` })), "network");
  });

  it("subdomains whose fetch lost the connection mid body are not sent again", async () => {
    const { base, hits } = await serve((_rq, rs) => {
      rs.writeHead(200, { "Content-Length": "100" });
      rs.write('{"subdomains":[');
      setTimeout(() => rs.socket?.destroy(), 20);
    });
    const r = routed(false, base);
    r.requests.answer({ body: "{}" });
    await failsWith(
      r.router.send(
        req({ url: `${base}/api/v1/subdomains?domain=example.com` }),
      ),
      "network",
    );
    expect(hits).toHaveLength(1);
    expect(r.requests.calls).toEqual([]);
  });

  it("subdomains whose fetch was refused are sent once through send", async () => {
    const base = `http://127.0.0.1:${await freePort()}`;
    const r = routed(false, base);
    r.requests.answer({ body: '{"subdomains":[]}' });
    const answered = await r.router.send(
      req({ url: `${base}/api/v1/subdomains?domain=example.com` }),
    );
    expect(answered.body).toBe('{"subdomains":[]}');
    expect(r.requests.calls).toHaveLength(1);
  });

  it("a redirect is not followed", async () => {
    const { base, hits } = await serve((rq, rs) => {
      if (rq.url === "/api/v1/meta") {
        rs.writeHead(302, { Location: "/elsewhere" });
        rs.end();
        return;
      }
      rs.writeHead(200);
      rs.end("{}");
    });
    const r = await fetchTransport(new TestClock(START)).send(
      req({ url: `${base}/api/v1/meta` }),
    );
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe("/elsewhere");
    expect(hits).toEqual(["/api/v1/meta"]);
  });

  it("a gzip answer is read and the headers are the server's", async () => {
    const zipped = gzipSync(enc('{"name":"Яндекс Почта"}'));
    const { base } = await serve((rq, rs) => {
      rs.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        "Content-Length": String(zipped.length),
        "X-Seen": rq.headers["user-agent"] ?? "",
      });
      rs.end(zipped);
    });
    const r = await fetchTransport(new TestClock(START)).send(
      req({ url: `${base}/api/v1/meta` }),
    );
    expect(r.body).toBe('{"name":"Яндекс Почта"}');
    expect(r.headers["x-seen"]).toBe("HirdmanRadarCaido/0.3.0");
  });

  it("a server that never answers is a timeout at the requested time", async () => {
    const { base } = await serve(() => {});
    const clock = new TestClock(START);
    const p = track(
      fetchTransport(clock).send(
        req({ url: `${base}/api/v1/meta`, timeoutMs: 75_000 }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(p.settled).toBe(false);
    await clock.advance(75_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((p.error as TransportError).failure).toBe("timeout");
  });
});

describe("repeated failure log", () => {
  // Ports Java RepeatedFailureTest as far as a log without a clock goes: each kind of note once.
  // not ported: whileItLastsOneLineEveryTenMinutes, aRecoveryIsOneLineAndTheNextFailureStartsAfresh: the repeat and
  //   the recovery line need a clock and a success signal; the save scheduler has them and tests them (Task 16).

  // not ported: the stack part of theFirstFailureIsLoggedWithItsStack: the log takes text only, so there is no
  //   cause and no stack to keep.

  it("the first failure is logged", () => {
    const lines: string[] = [];
    const log = repeatedFailureLog((s) => lines.push(s));
    log("save", "Hirdman Radar: results could not be saved");
    expect(lines).toEqual(["Hirdman Radar: results could not be saved"]);
  });

  it("a kind is logged once while it lasts", () => {
    const lines: string[] = [];
    const log = repeatedFailureLog((s) => lines.push(s));
    for (let i = 0; i < 20; i++) log("added-other", `note ${i}`);
    expect(lines).toEqual(["note 0"]);
  });

  it("each kind is logged on its own", () => {
    const lines: string[] = [];
    const log = repeatedFailureLog((s) => lines.push(s));
    log("added-credentials", "a");
    log("added-other", "b");
    log("added-credentials", "c");
    expect(lines).toEqual(["a", "b"]);
  });
});
