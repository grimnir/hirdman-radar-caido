import { describe, expect, it, vi } from "vitest";

import {
  LOGIN_WATCH_CAPS,
  LoginWatch,
  MAX_SEEN_BODY,
  ResultStore,
} from "../../src/index";
import { seen } from "../support/seen-response";
import { byteLoopMs, medianMs } from "../support/timing";

const PASSWORD = "<input type=password>";

function setup(...hosts: string[]) {
  const store = new ResultStore();
  store.found("example.com", hosts);
  return { store, watch: new LoginWatch(store, LOGIN_WATCH_CAPS) };
}

function login(store: ResultStore, host: string) {
  return store.host(host)?.login;
}

describe("LoginWatch", () => {
  it("a redirect to a shared sign in is noted without the provider address", () => {
    const { store, watch } = setup("portal.example.com", "b.example.com");
    const a = seen({
      host: "portal.example.com",
      path: "/portal/home",
      status: 302,
      contentType: "text/html",
      headers: {
        Location: "https://acme.okta.com/app/x/sso/saml?SAMLRequest=abc",
      },
    });
    watch.seen(a.response);
    expect(login(store, "portal.example.com")).toEqual({
      kind: "FEDERATED",
      label: "Okta sign-in",
      path: "/portal/",
    });
    expect(a.reads()).toBe(0);
    const b = seen({
      host: "b.example.com",
      path: "/",
      status: 302,
      contentType: "text/html",
      headers: { Location: "https://okta.com.evil.example.org/x" },
    });
    watch.seen(b.response);
    expect(login(store, "b.example.com")).toBeUndefined();
  });

  it("jenkins is noted on its header and a plain login is not", () => {
    const { store, watch } = setup("ci.example.com", "web.example.com");
    watch.seen(
      seen({
        host: "ci.example.com",
        path: "/login",
        contentType: "text/html",
        headers: { "X-Jenkins": "2.440.1" },
        body: PASSWORD,
      }).response,
    );
    expect(login(store, "ci.example.com")).toEqual({
      kind: "KNOWN_PATH",
      label: "Jenkins",
      path: "/login",
    });
    watch.seen(
      seen({
        host: "web.example.com",
        path: "/login",
        contentType: "text/html",
        body: PASSWORD,
      }).response,
    );
    expect(login(store, "web.example.com")?.label).toBe("Password form");
  });

  it("only hosts the radar knows are looked at", () => {
    const { store, watch } = setup();
    const s = seen({
      host: "vpn.example.com",
      path: "/remote/login",
      contentType: "text/html",
      body: PASSWORD,
    });
    expect(watch.seen(s.response)).toBeUndefined();
    expect(store.all()).toEqual([]);
    expect(s.reads()).toBe(0);
  });

  it("notes the strongest sign and stops reading bodies", () => {
    const { store, watch } = setup("vpn.example.com");
    const json = seen({
      host: "vpn.example.com",
      contentType: "application/json",
      body: PASSWORD,
    });
    watch.seen(json.response);
    expect(login(store, "vpn.example.com")).toBeUndefined();
    expect(json.reads()).toBe(0);
    let reads = 0;
    const html = (o: Parameters<typeof seen>[0]) => {
      const s = seen({
        host: "VPN.example.com",
        contentType: "text/html",
        ...o,
      });
      const r = watch.seen(s.response);
      reads += s.reads();
      return r;
    };
    html({ path: "/login", body: "<form><input name=p TYPE = 'Password'>" });
    expect(login(store, "vpn.example.com")).toEqual({
      kind: "PASSWORD_FORM",
      label: "Password form",
      path: "/login",
    });
    html({ path: "/other", body: PASSWORD });
    expect(login(store, "vpn.example.com")?.path).toBe("/login");
    expect(reads).toBe(1);
    html({ path: "/x", status: 401, headers: { "WWW-Authenticate": "NTLM" } });
    expect(login(store, "vpn.example.com")?.label).toBe("NTLM sign-in");
    html({ path: "/remote/login" });
    expect(login(store, "vpn.example.com")?.label).toBe("FortiGate SSL VPN");
  });

  it("reads only the start of a big body", () => {
    const { store, watch } = setup("a.example.com");
    const s = seen({
      contentType: "text/html",
      body: `${"x".repeat(LOGIN_WATCH_CAPS.bodyBytes)}${PASSWORD}`,
    });
    watch.seen(s.response);
    expect(login(store, "a.example.com")).toBeUndefined();
    expect(s.reads()).toBe(1);
  });

  it("only the body is searched", () => {
    // Java put a header line in front of the body; here headers never reach the search.
    const { store, watch } = setup("a.example.com");
    watch.seen(
      seen({
        contentType: "text/html",
        headers: { "X-Note": "type=password" },
        body: "<p>hi</p>",
      }).response,
    );
    expect(login(store, "a.example.com")).toBeUndefined();
  });

  it("huge responses are not read", () => {
    const { store, watch } = setup("a.example.com");
    const big = seen({
      contentType: "text/html",
      headers: { "Content-Length": String(MAX_SEEN_BODY + 1) },
      body: PASSWORD,
    });
    watch.seen(big.response);
    expect(login(store, "a.example.com")).toBeUndefined();
    expect(big.reads()).toBe(0);
    watch.seen(
      seen({
        contentType: "text/html",
        headers: { "Content-Length": "junk" },
        body: PASSWORD,
      }).response,
    );
    expect(login(store, "a.example.com")?.label).toBe("Password form");
  });

  it("a body over the cap is not searched even without Content-Length", () => {
    // Chunked answers carry no Content-Length; the length the adapter reports decides.
    const { store, watch } = setup("a.example.com");
    const s = seen({
      contentType: "text/html",
      body: PASSWORD,
      bodyLength: MAX_SEEN_BODY + 100,
    });
    watch.seen(s.response);
    expect(login(store, "a.example.com")).toBeUndefined();
    expect(s.reads()).toBe(0);
    const exact = seen({
      contentType: "text/html",
      body: PASSWORD,
      bodyLength: MAX_SEEN_BODY,
    });
    watch.seen(exact.response);
    expect(exact.reads()).toBe(1);
  });

  it("a host is searched thirty times without a password field and then left alone", () => {
    const { store, watch } = setup("a.example.com", "b.example.com");
    let reads = 0;
    for (let i = 0; i < 30; i++) {
      const s = seen({
        path: `/p${i}`,
        contentType: "text/html",
        body: "<p>no form</p>",
      });
      watch.seen(s.response);
      reads += s.reads();
    }
    expect(reads).toBe(30);
    const late = seen({ path: "/x", contentType: "text/html", body: PASSWORD });
    watch.seen(late.response);
    expect(late.reads()).toBe(0);
    expect(login(store, "a.example.com")).toBeUndefined();
    watch.seen(
      seen({
        host: "b.example.com",
        path: "/x",
        contentType: "text/html",
        body: PASSWORD,
      }).response,
    );
    expect(login(store, "b.example.com")?.label).toBe("Password form");
  });

  it("a host over its budget is not asked for its body or its type", () => {
    const { watch } = setup("a.example.com");
    for (let i = 0; i < LOGIN_WATCH_CAPS.perHost; i++) {
      watch.seen(
        seen({ contentType: "text/html", body: "<p>no form</p>" }).response,
      );
    }
    const s = seen({
      path: "/y",
      contentType: "text/html",
      body: "<p>no form</p>",
    });
    let typeReads = 0;
    const spied = {
      ...s.response,
      get contentType() {
        typeReads++;
        return "text/html";
      },
    };
    watch.seen(spied);
    expect(typeReads).toBe(0);
    expect(s.reads()).toBe(0);
  });

  it("non-HTML responses do not use the budget", () => {
    const { store, watch } = setup("a.example.com");
    for (let i = 0; i < LOGIN_WATCH_CAPS.perHost + 5; i++) {
      watch.seen(
        seen({ path: `/s${i}.js`, contentType: "text/javascript", body: "x" })
          .response,
      );
    }
    watch.seen(
      seen({ path: "/login", contentType: "text/html", body: PASSWORD })
        .response,
    );
    expect(login(store, "a.example.com")?.label).toBe("Password form");
  });

  it("a page without the word skips the regex and an empty body is not a form", () => {
    const { store, watch } = setup("a.example.com");
    const s = seen({
      contentType: "text/html",
      body: `<html>${"x".repeat(1000)}</html>`,
    });
    expect(watch.seen(s.response)).toBeUndefined();
    expect(s.reads()).toBe(1);
    watch.seen(seen({ contentType: "text/html", body: "" }).response);
    expect(login(store, "a.example.com")).toBeUndefined();
  });

  it("the stated type decides and only HTML is read", () => {
    const { store, watch } = setup("a.example.com");
    let reads = 0;
    for (const t of [
      "application/json",
      "text/javascript",
      "text/css",
      "image/png",
      "image/svg+xml",
      "text/plain",
      "text/xml",
    ]) {
      const s = seen({ path: "/x", contentType: t, body: PASSWORD });
      watch.seen(s.response);
      reads += s.reads();
    }
    expect(reads).toBe(0);
    watch.seen(
      seen({
        path: "/login",
        contentType: "Text/HTML; charset=utf-8",
        body: PASSWORD,
      }).response,
    );
    expect(login(store, "a.example.com")?.label).toBe("Password form");
  });

  it("a page whose headers state no type is not read", () => {
    // Java asked Burp to guess the type of such a page; a hook has only the headers, so it does not read it.
    const { store, watch } = setup("a.example.com");
    const s = seen({ path: "/login", body: PASSWORD });
    watch.seen(s.response);
    expect(s.reads()).toBe(0);
    expect(login(store, "a.example.com")).toBeUndefined();
  });

  it("a brotli page is skipped without using the budget", () => {
    const { store, watch } = setup("a.example.com");
    let reads = 0;
    for (let i = 0; i < LOGIN_WATCH_CAPS.perHost + 5; i++) {
      const s = seen({
        path: "/login",
        contentType: "text/html",
        headers: { "Content-Encoding": "br" },
        body: PASSWORD,
      });
      watch.seen(s.response);
      reads += s.reads();
    }
    expect(reads).toBe(0);
    watch.seen(
      seen({ path: "/login", contentType: "text/html", body: PASSWORD })
        .response,
    );
    expect(login(store, "a.example.com")?.label).toBe("Password form");
  });

  it("a gzip or deflate page is read through the body the adapter decoded", () => {
    // not ported: the inflating itself (Java BodyReader.inflatePrefix) is the Caido adapter's job; here the decoded start arrives.
    const { store, watch } = setup("a.example.com", "b.example.com");
    watch.seen(
      seen({
        path: "/login",
        contentType: "text/html",
        headers: { "Content-Encoding": "gzip" },
        body: PASSWORD,
      }).response,
    );
    watch.seen(
      seen({
        host: "b.example.com",
        path: "/login",
        contentType: "text/html",
        headers: { "Content-Encoding": "Deflate" },
        body: PASSWORD,
      }).response,
    );
    expect(login(store, "a.example.com")?.label).toBe("Password form");
    expect(login(store, "b.example.com")?.label).toBe("Password form");
  });

  it("a 512 KiB HTML body is searched fast (timing guard)", () => {
    const store = new ResultStore();
    const hosts = Array.from({ length: 60 }, (_, i) => `h${i}.example.com`);
    store.found("example.com", hosts);
    const watch = new LoginWatch(store, LOGIN_WATCH_CAPS);
    const body = `<html>${"x".repeat(512 * 1024 - 40)} the password is no field`;
    const responses = hosts.map(
      (host) => seen({ host, contentType: "text/html", body }).response,
    );
    const baseline = byteLoopMs(new TextEncoder().encode(body));
    const took = medianMs(responses.length, (i) => {
      const r = responses[i];
      if (r !== undefined) watch.seen(r);
    });
    // relative to a plain byte loop on this machine, with a generous absolute ceiling
    expect(took).toBeLessThan(baseline * 6);
    expect(took).toBeLessThan(30);
  });

  it("finds the form without TextDecoder or TextEncoder in the runtime", () => {
    const { store, watch } = setup("a.example.com");
    const s = seen({
      path: "/login",
      contentType: "text/html",
      body: `<html>${"x".repeat(20_000)}<input type=password>`,
    });
    vi.stubGlobal("TextDecoder", undefined);
    vi.stubGlobal("TextEncoder", undefined);
    try {
      watch.seen(s.response);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(login(store, "a.example.com")?.label).toBe("Password form");
  });

  it("matches type = password as the regex does, on bytes", () => {
    const cases: [string, boolean][] = [
      ['<input type="PASSWORD">', true],
      ["<input TYPE\n=\t'password'>", true],
      ["<input type=password>", true],
      ["<input type =  password>", true],
      ["<input type='text' name=password>", false],
      ["<input typo=password>", false],
      ['type="x password"', false],
      ["password", false],
      ["=password", false],
    ];
    for (const [body, expected] of cases) {
      const { store, watch } = setup("a.example.com");
      watch.seen(
        seen({ path: "/login", contentType: "text/html", body }).response,
      );
      expect(login(store, "a.example.com") !== undefined, body).toBe(expected);
    }
  });

  it("a query string is not part of the path", () => {
    const { store, watch } = setup("a.example.com");
    watch.seen(
      seen({ path: "/login?next=/x", contentType: "text/html", body: PASSWORD })
        .response,
    );
    expect(login(store, "a.example.com")?.path).toBe("/login");
  });

  // not ported: aResponseIsReadWhileTheStoreIsLocked (Java threads and a monitor lock; one JS thread here)
});
