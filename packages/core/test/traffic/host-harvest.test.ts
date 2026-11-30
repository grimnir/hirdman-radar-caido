import { describe, expect, it, vi } from "vitest";

import {
  HARVEST_CAPS,
  HostHarvest,
  LOGIN_WATCH_CAPS,
  MAX_SEEN_BODY,
  ResultStore,
} from "../../src/index";
import { seen, type SeenOptions } from "../support/seen-response";
import { medianMs } from "../support/timing";

function setup() {
  const store = new ResultStore();
  store.found("example.com", ["www.example.com"]);
  const harvest = new HostHarvest(store);
  const hosts = (): string[] => store.domain("example.com").map((r) => r.host);
  return { store, harvest, hosts };
}

function html(body: string, o: SeenOptions = {}) {
  return seen({ contentType: "text/html", body, ...o });
}

describe("HostHarvest", () => {
  it("names under a table domain become Found rows seen in responses", () => {
    const { store, harvest, hosts } = setup();
    const added = harvest.seen(
      html(
        "<a href='https://sso.example.com/x'>x</a> <script src=\"//cdn-int.example.com/a.js\"></script>" +
          " mail: ops@mail.example.com. and jquery.min.js and example.org",
      ).response,
    );
    expect(hosts()).toEqual([
      "www.example.com",
      "sso.example.com",
      "cdn-int.example.com",
      "mail.example.com",
    ]);
    expect(added).toEqual([
      "sso.example.com",
      "cdn-int.example.com",
      "mail.example.com",
    ]);
    expect(store.seenInResponses("sso.example.com")).toBe(true);
    expect(store.seenInResponses("www.example.com")).toBe(false);
  });

  it("headers are searched too", () => {
    const { harvest, hosts } = setup();
    harvest.seen(
      seen({
        status: 302,
        headers: {
          Location: "https://login.example.com/start",
          "Content-Security-Policy":
            "default-src 'self' *.example.com api-int.example.com",
        },
      }).response,
    );
    expect(hosts()).toEqual([
      "www.example.com",
      "login.example.com",
      "api-int.example.com",
    ]);
  });

  it("the domain itself, wildcards, internal names and IPs are dropped", () => {
    const { harvest, hosts } = setup();
    harvest.seen(
      html(
        "example.com *.wild.example.com a@example.com 10.0.0.1 host.example.com.evil.example.org " +
          "x.example.com.internal 192.168.1.example.com",
      ).response,
    );
    // digits are a valid label; only the all-digit last label is an IP
    expect(hosts()).toEqual(["www.example.com", "192.168.1.example.com"]);
  });

  it("the most specific table domain takes the name", () => {
    const { store, harvest, hosts } = setup();
    store.found("corp.example.com", ["www.corp.example.com"]);
    harvest.seen(
      html(
        "https://a.b.corp.example.com/ https://corp.example.com/ https://z.example.com/",
      ).response,
    );
    expect(
      store
        .domain("corp.example.com")
        .map((r) => r.host)
        .filter((h) => h.startsWith("a.")),
    ).toEqual(["a.b.corp.example.com"]);
    expect(hosts()).toContain("z.example.com");
    // a domain that is itself in the table is not made a subdomain
    expect(hosts()).not.toContain("corp.example.com");
  });

  it("case and percent and escape prefixes are handled", () => {
    const { harvest, hosts } = setup();
    harvest.seen(
      html(
        "https%3A%2F%2FSSO.Example.COM%2Fx \\u002Fapi.example.com \\x2Fvpn.example.com",
      ).response,
    );
    expect(hosts()).toEqual([
      "www.example.com",
      "sso.example.com",
      "api.example.com",
      "vpn.example.com",
    ]);
  });

  it("known rows are not added or counted again", () => {
    const { harvest, hosts } = setup();
    const first = harvest.seen(
      html("www.example.com sso.example.com").response,
    );
    expect(first).toEqual(["sso.example.com"]);
    const size = hosts().length;
    expect(
      harvest.seen(html("www.example.com sso.example.com").response),
    ).toEqual([]);
    expect(hosts()).toHaveLength(size);
  });

  it("at most fifty new names per response", () => {
    const { harvest, hosts } = setup();
    const body = Array.from(
      { length: 80 },
      (_, i) => `h${i}.example.com `,
    ).join("");
    harvest.seen(html(body).response);
    expect(hosts()).toHaveLength(1 + 50);
    harvest.seen(html(body).response);
    // the rest comes with the next response
    expect(hosts()).toHaveLength(1 + 80);
  });

  it("at most two thousand names per domain in a session", () => {
    const { harvest, store } = setup();
    for (let round = 0; round < 45; round++) {
      const body = Array.from(
        { length: 50 },
        (_, i) => `h${round * 50 + i}.example.com `,
      ).join("");
      harvest.seen(html(body).response);
    }
    expect(store.domain("example.com")).toHaveLength(
      1 + HARVEST_CAPS.perDomain,
    );
  });

  // not ported: offReadsNothing (the "find hosts in responses" setting is read by the Caido adapter, which then never calls seen)

  it("without any table domain nothing is read", () => {
    const harvest = new HostHarvest(new ResultStore());
    const s = html("sso.example.com");
    expect(harvest.seen(s.response)).toEqual([]);
    expect(s.reads()).toBe(0);
  });

  it("only text bodies are searched", () => {
    const { harvest, hosts } = setup();
    const body = "sso.example.com";
    const png = seen({ contentType: "image/png", body });
    const none = seen({ body });
    harvest.seen(png.response);
    harvest.seen(none.response);
    expect(hosts()).toEqual(["www.example.com"]);
    expect(png.reads() + none.reads()).toBe(0);
    harvest.seen(
      seen({ contentType: "application/javascript", body }).response,
    );
    expect(hosts()).toEqual(["www.example.com", "sso.example.com"]);
  });

  it("gzip and deflate bodies come decoded and brotli is skipped", () => {
    // not ported: inflating (Java BodyReader.inflatePrefix); the adapter hands over the decoded start
    const { harvest, hosts } = setup();
    harvest.seen(
      seen({
        contentType: "text/html",
        headers: { "Content-Encoding": "gzip" },
        body: "go to gz.example.com now",
      }).response,
    );
    harvest.seen(
      seen({
        contentType: "application/json",
        headers: { "Content-Encoding": "deflate" },
        body: "go to df.example.com now",
      }).response,
    );
    const br = seen({
      contentType: "text/html",
      headers: { "Content-Encoding": "br" },
      body: "br.example.com",
    });
    harvest.seen(br.response);
    expect(br.reads()).toBe(0);
    expect(hosts()).toEqual([
      "www.example.com",
      "gz.example.com",
      "df.example.com",
    ]);
  });

  it("only the start of a big body and nothing of a huge one is read", () => {
    const { harvest, hosts } = setup();
    const filler = "x ".repeat(LOGIN_WATCH_CAPS.bodyBytes / 2);
    harvest.seen(html(`${filler}late.example.com`).response);
    expect(hosts()).not.toContain("late.example.com");
    const huge = html("sso.example.com", {
      headers: { "Content-Length": String(MAX_SEEN_BODY + 1) },
    });
    harvest.seen(huge.response);
    const chunked = html("sso.example.com", {
      bodyLength: MAX_SEEN_BODY + 100,
    });
    harvest.seen(chunked.response);
    expect(hosts()).toEqual(["www.example.com"]);
    expect(huge.reads() + chunked.reads()).toBe(0);
  });

  it("a token of any shape is handled without an error", () => {
    const { harvest, hosts } = setup();
    const odd = [
      "...",
      "-.-",
      ".example.com",
      "a..example.com",
      "-a.example.com",
      "a-.example.com",
      `${"x".repeat(300)}.example.com`,
      `${"y".repeat(64)}.example.com`,
      "é.example.com",
    ];
    harvest.seen(html(odd.join(" ")).response);
    expect(hosts()).toEqual(["www.example.com"]);
  });

  it("nested url encoding and json escapes do not leave a letter on the name", () => {
    const { harvest, hosts } = setup();
    harvest.seen(
      html(
        "next=https%253A%252F%252Fsso.example.com x=https%25252Fdeep.example.com",
      ).response,
    );
    harvest.seen(
      html('{"a":"\\nnl.example.com\\ttab.example.com\\rcr.example.com"}')
        .response,
    );
    harvest.seen(html("\\\\nas.example.com").response);
    expect(hosts()).toEqual([
      "www.example.com",
      "sso.example.com",
      "deep.example.com",
      "nl.example.com",
      "tab.example.com",
      "cr.example.com",
      "nas.example.com",
    ]);
  });

  // not ported: theDomainCapIsHardUnderConcurrency (Java threads; the cap is checked above on one thread)
  // not ported: aTokenWhoseLastLabelIsNoTableDomainsIsNotLookedUp (store.lastLabels() is not ported; owner lookup decides)

  it("pins the body rule: text types, host with or without a row, the byte cap and the 8 MiB limit", () => {
    // The brief's "HTML only, host with a row, no login page yet" rule is LoginWatch's. HostHarvest keeps Java's rule.
    const { harvest, hosts } = setup();
    const types = [
      "text/html",
      "application/json",
      "application/ld+json",
      "text/javascript",
      "application/javascript",
      "text/css",
      "text/xml",
      "application/atom+xml",
      "text/plain",
      "text/event-stream",
    ];
    for (const [i, type] of types.entries()) {
      const s = seen({
        host: "unknown.example.org",
        contentType: type,
        body: `t${i}.example.com`,
      });
      harvest.seen(s.response);
      expect(s.reads(), type).toBe(1);
    }
    expect(hosts()).toHaveLength(1 + types.length);
    for (const type of [
      "image/png",
      "application/octet-stream",
      "font/woff2",
      "video/mp4",
    ]) {
      const s = seen({ contentType: type, body: "no.example.com" });
      harvest.seen(s.response);
      expect(s.reads(), type).toBe(0);
    }
    expect(hosts()).not.toContain("no.example.com");
    const cap = LOGIN_WATCH_CAPS.bodyBytes;
    harvest.seen(
      html(`${"x ".repeat(cap / 2 - 10)}in.example.com late.example.com`)
        .response,
    );
    expect(hosts()).toContain("in.example.com");
    expect(hosts()).not.toContain("late.example.com");
    const huge = html("huge.example.com", { bodyLength: MAX_SEEN_BODY + 1 });
    harvest.seen(huge.response);
    expect(huge.reads()).toBe(0);
    const edge = html("edge.example.com", { bodyLength: MAX_SEEN_BODY });
    harvest.seen(edge.response);
    expect(edge.reads()).toBe(1);
  });

  it("a 512 KiB script is scanned in place: no big string is built (cost pinned without timing)", () => {
    const { harvest } = setup();
    // The worst case: a dotted token every 5 bytes.
    const body = "a.b.c(d.e,f.g);".repeat(Math.floor((512 * 1024) / 15));
    const response = seen({ contentType: "text/javascript", body }).response;
    const original = String.fromCharCode;
    let calls = 0;
    let widest = 0;
    const spy = vi
      .spyOn(String, "fromCharCode")
      .mockImplementation((...codes: number[]) => {
        calls++;
        widest = Math.max(widest, codes.length);
        return original(...codes);
      });
    try {
      harvest.seen(response);
    } finally {
      spy.mockRestore();
    }
    // Java's "compares bytes, allocates nothing": at most a token's own letters are turned into text, one at a time. The old
    // code spread 8 KiB slices of the body into fromCharCode, 64 calls of 8192 arguments each.
    expect(widest).toBeLessThanOrEqual(16);
    expect(calls).toBeLessThanOrEqual(body.length);
    // a generous ceiling for a gross regression
    const responses = Array.from(
      { length: 10 },
      () => seen({ contentType: "text/javascript", body }).response,
    );
    expect(
      medianMs(responses.length, (i) => {
        const r = responses[i];
        if (r !== undefined) harvest.seen(r);
      }),
    ).toBeLessThan(50);
  });

  it("finds names without TextDecoder or TextEncoder in the runtime", () => {
    const { harvest, hosts } = setup();
    const s = seen({
      contentType: "text/html",
      body: "<a href='https://sso.example.com/'>",
      headers: { Location: "https://login.example.com/x" },
    });
    vi.stubGlobal("TextDecoder", undefined);
    vi.stubGlobal("TextEncoder", undefined);
    try {
      harvest.seen(s.response);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(hosts()).toEqual([
      "www.example.com",
      "login.example.com",
      "sso.example.com",
    ]);
  });

  it("headers of a response are all read when the adapter lists their names", () => {
    const { harvest, hosts } = setup();
    harvest.seen(
      seen({ headers: { "X-Backend": "https://be-int.example.com/" } })
        .response,
    );
    expect(hosts()).toContain("be-int.example.com");
  });
});
