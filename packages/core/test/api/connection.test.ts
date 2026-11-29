import { describe, expect, it } from "vitest";

import { parseServerUrl, ServerUrlError } from "../../src/index";

function problem(url: string | undefined): string {
  try {
    parseServerUrl(url);
  } catch (e) {
    expect(e).toBeInstanceOf(ServerUrlError);
    return (e as Error).message;
  }
  throw new Error("expected ServerUrlError");
}

describe("parseServerUrl", () => {
  it("trims trailing slash", () => {
    const s = parseServerUrl("  https://scan.example.com/ ");
    expect(s.origin).toBe("https://scan.example.com");
    expect(s.host).toBe("scan.example.com");
  });

  it("keeps port and lower cases host", () => {
    expect(parseServerUrl("HTTPS://Scan.Example.com:8443").origin).toBe(
      "https://scan.example.com:8443",
    );
  });

  it("rejects plain http to remote host", () => {
    expect(problem("http://scan.example.com")).toBe(
      "Server URL must start with https://",
    );
    expect(problem("ftp://scan.example.com")).toBe(
      "Server URL must start with https://",
    );
    expect(problem("scan.example.com")).toBe(
      "Server URL must start with https://",
    );
  });

  it("allows local http", () => {
    expect(parseServerUrl("http://localhost:8080").origin).toBe(
      "http://localhost:8080",
    );
    expect(parseServerUrl("http://127.0.0.1:8090").host).toBe("127.0.0.1");
    expect(parseServerUrl("http://[::1]:8090").host).toBe("[::1]");
  });

  it("rejects path", () => {
    expect(problem("https://scan.example.com/api")).toBe(
      "Server URL must not contain a path",
    );
  });

  it("rejects user info, query and fragment", () => {
    expect(problem("https://u:p@scan.example.com")).toBe(
      "Server URL is not valid",
    );
    expect(problem("https://scan.example.com?x=1")).toBe(
      "Server URL is not valid",
    );
    expect(problem("https://scan.example.com#x")).toBe(
      "Server URL is not valid",
    );
  });

  it("rejects empty and broken", () => {
    expect(problem("")).toBe("Server URL is not valid");
    expect(problem(undefined)).toBe("Server URL is not valid");
    expect(problem("https://")).toBe("Server URL is not valid");
    expect(problem("https://scan example.com")).toBe("Server URL is not valid");
  });
});
