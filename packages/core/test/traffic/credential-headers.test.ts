import { describe, expect, it } from "vitest";

import { classifyAddedHeaders } from "../../src/index";

// There is no CredentialHeadersTest in Java: these follow the rule in CredentialHeaders.java.
const EXPECTED = new Set([
  "user-agent",
  "accept",
  "content-type",
  "x-api-key",
  "host",
  "content-length",
  "connection",
]);

describe("classifyAddedHeaders", () => {
  it("our own headers and the transport's are not mentioned", () => {
    expect(
      classifyAddedHeaders(
        [
          "Host",
          "User-Agent",
          "ACCEPT",
          "Content-Type",
          "X-API-Key",
          "Content-Length",
          "Connection",
        ],
        EXPECTED,
      ),
    ).toEqual({ credentials: [], other: [] });
  });

  it("names that carry a login, a session or a key are credentials", () => {
    for (const name of [
      "Cookie",
      "Authorization",
      "Proxy-Authorization",
      "X-Auth-User",
      "X-Token",
      "X-Session-Id",
      "Api-Key",
      "X-Secret",
      "X-CSRF-Token",
      "X-XSRF-TOKEN",
      "X-Password",
      "X-JWT-Assertion",
      "Bearer",
    ]) {
      expect(classifyAddedHeaders([name], EXPECTED), name).toEqual({
        credentials: [name],
        other: [],
      });
    }
  });

  it("any other added header goes to other", () => {
    expect(
      classifyAddedHeaders(["X-Forwarded-For", "Accept-Language"], EXPECTED),
    ).toEqual({
      credentials: [],
      other: ["X-Forwarded-For", "Accept-Language"],
    });
  });

  it("pseudo-headers are skipped", () => {
    expect(
      classifyAddedHeaders(
        [":method", ":path", ":authority", ":scheme"],
        EXPECTED,
      ),
    ).toEqual({ credentials: [], other: [] });
  });

  it("a name is listed once and keeps the case it was sent in", () => {
    expect(
      classifyAddedHeaders(
        ["Cookie", "Cookie", "X-Trace", "X-Trace", "x-trace"],
        EXPECTED,
      ),
    ).toEqual({ credentials: ["Cookie"], other: ["X-Trace", "x-trace"] });
  });

  it("the expected set is compared in lower case", () => {
    expect(classifyAddedHeaders(["Accept"], new Set(["accept"]))).toEqual({
      credentials: [],
      other: [],
    });
  });

  it("the order of the sent names is kept within each list", () => {
    expect(
      classifyAddedHeaders(["X-B", "Cookie", "X-A", "Authorization"], EXPECTED),
    ).toEqual({
      credentials: ["Cookie", "Authorization"],
      other: ["X-B", "X-A"],
    });
  });
});
