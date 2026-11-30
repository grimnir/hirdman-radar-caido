import { describe, expect, it } from "vitest";

import {
  breachSource,
  DEFAULT_OPTIONS,
  diagnostics,
  type DiagnosticsFacts,
  exportCsv,
  exportJson,
  hostResult,
  isDefaultServer,
  markdownSummary,
  type Options,
  reportBlock,
} from "../../src/index";

// Ported from DiagnosticsTest (the text part). Burp's version, build, edition and BApp/jar source have no Caido counterpart
// and the Java line is the OS line now. Verify TLS became "Direct connection" (directTls), and "Add subdomains to the
// site map" is gone with its setting: Caido cannot add subdomains to its Sitemap.
// not ported: burpIsReadFromMontoyaWithoutTheFilePath (reads the Montoya API, Burp plumbing).

const DEFAULT_SERVER = "https://scan.example.com/";

/** Java's options(url): the settings DiagnosticsTest uses, on the given Server URL. */
function options(url: string): Options {
  return {
    ...DEFAULT_OPTIONS,
    serverUrl: url,
    autoFindings: true,
    includeOutOfScope: false,
    lowest: "HIGH",
    watchTraffic: true,
    recheckNotChecked: true,
    attempts: 3,
    alwaysRescan: true,
  };
}

function facts(over: Partial<DiagnosticsFacts> = {}): DiagnosticsFacts {
  return {
    caidoVersion: "0.52.0",
    pluginVersion: "0.3.0",
    os: "macOS 15.1",
    options: options(DEFAULT_OPTIONS.serverUrl),
    privateProject: false,
    rows: 120,
    jobs: 3,
    orphanProjects: 2,
    ...over,
  };
}

describe("diagnostics", () => {
  it("theBlockNamesTheVersionsTheSettingsAndTheCounts", () => {
    const text = diagnostics(facts());
    expect(text.startsWith("Hirdman Radar diagnostics\n")).toBe(true);
    expect(text).toContain("Plugin: 0.3.0");
    expect(text).toContain("Caido: 0.52.0");
    expect(text).toContain("OS: macOS 15.1");
    expect(text).toContain("Server URL: default");
    expect(text).toContain("Direct connection: off");
    expect(text).toContain("Create findings automatically: on");
    expect(text).toContain("Include out-of-scope hosts: off");
    expect(text).toContain("Lowest severity: High");
    expect(text).toContain("Check new hosts from traffic: on");
    expect(text).toContain("Re-check hosts that could not be checked: on");
    expect(text).toContain("Attempts: 3");
    expect(text).toContain("Always rescan: on");
    expect(text).toContain("Private project: off");
    expect(text).toContain("Results: 120 rows, 3 jobs");
    expect(text).toContain("Orphan projects: 2");
    expect(text.endsWith("\n")).toBe(true);
    expect(
      diagnostics(facts({ options: { ...options("x"), directTls: true } })),
    ).toContain("Direct connection: on");
    expect(text).not.toContain("Sitemap");
  });

  it("the lines come in Burp's order", () => {
    expect(diagnostics(facts())).toBe(
      [
        "Hirdman Radar diagnostics",
        "Plugin: 0.3.0",
        "Caido: 0.52.0",
        "OS: macOS 15.1",
        "Server URL: default",
        "Direct connection: off",
        "Create findings automatically: on",
        "Include out-of-scope hosts: off",
        "Lowest severity: High",
        "Check new hosts from traffic: on",
        "Re-check hosts that could not be checked: on",
        "Attempts: 3",
        "Always rescan: on",
        "Private project: off",
        "Results: 120 rows, 3 jobs",
        "Orphan projects: 2",
        "",
      ].join("\n"),
    );
  });

  it("aServerOtherThanTheDefaultIsOnlyCalledCustom", () => {
    for (const url of [
      "https://radar.internal.example:8443/api",
      "http://bad",
      "not a url",
      "",
    ]) {
      expect(diagnostics(facts({ options: options(url) })), url).toContain(
        "Server URL: custom",
      );
    }
    expect(
      diagnostics(facts({ options: options("https://scan.hirdman.pro/") })),
    ).toContain("Server URL: default");
    expect(isDefaultServer("https://scan.example.com", DEFAULT_SERVER)).toBe(
      true,
    );
    expect(isDefaultServer(" HTTPS://scan.example.com/ ", DEFAULT_SERVER)).toBe(
      true,
    );
    expect(isDefaultServer("not a url", DEFAULT_SERVER)).toBe(false);
  });

  it("theBlockHoldsNoDomainsHostsPathsUsersOrKeys", () => {
    const url =
      "https://secret-radar.client-internal.example:8443/api/v1?key=KEY-123456";
    const text = diagnostics(
      facts({ options: options(url), rows: 5, jobs: 2 }),
    );
    for (const value of [
      url,
      "secret-radar",
      "client-internal",
      "8443",
      "KEY-123456",
      "example.com",
      "http",
      "://",
    ]) {
      expect(text, value).not.toContain(value);
    }
    expect(text).toContain("Server URL: custom");
  });

  // Added for Caido.
  it("diagnostics leaks no host, domain or server url", () => {
    const row = hostResult({
      host: "vpn.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      checkedAt: Date.parse("2026-11-17T20:00:00Z"),
      sources: [breachSource("Stealer Logs", "2024-03", 1)],
    });
    const server = "https://radar.example.org";
    // The rows and the server only reach the block as numbers and a default/custom word.
    const text = diagnostics(
      facts({
        rows: [row].length,
        options: options(server),
      }),
    );
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("example.org");
    expect(text).not.toContain(server);
    expect(text).toContain("Server URL: custom");
    // The other texts do carry the domain: the block must not be built from them.
    expect(
      exportJson([row], {
        domain: "example.com",
        inScope: () => true,
        site: server,
        version: "0.3.0",
        nowMs: Date.parse("2026-11-18T00:00:00Z"),
      }),
    ).toContain("example.com");
    expect(exportCsv([row], { inScope: () => true, nowMs: 0 })).toContain(
      "example.com",
    );
    expect(reportBlock([row], undefined)).toContain("example.com");
    expect(markdownSummary("example.com", [row], undefined, 0)).toContain(
      "example.com",
    );
  });

  it("a fact that is not one line cannot add lines to the block", () => {
    const text = diagnostics(facts({ os: "Linux\nServer URL: https://x" }));
    expect(text.split("\n").filter((l) => l.startsWith("Server URL"))).toEqual([
      "Server URL: default",
    ]);
  });
});
