/* eslint-disable @typescript-eslint/no-explicit-any -- the exported JSON is edited and read as an untyped tree, as the Java tests did with Gson */
import { describe, expect, it } from "vitest";

import {
  breachSource,
  exportedLoginPage,
  exportJson,
  hostResult,
  type HostResult,
  hostRisk,
  hostStatusLabel,
  IMPORT_MAX_CHARS,
  IMPORT_MAX_NOTES,
  IMPORT_MAX_TEXT,
  importJson,
  ImportRefused,
  type LoginPage,
  loginPageCodes,
  finding as makeFinding,
  planFindings,
  previous,
  PREVIOUS_FIRST,
  riskLabel,
  triage,
  TRIAGE_NONE,
  withLogin,
  withPrevious,
} from "../../src/index";
import { problem } from "../support/safe-text";

// Ported from ResultsImportTest. The export is edited as a JSON tree, as the Java tests did with Gson.

type J = Record<string, any>;

const AT = Date.parse("2026-11-17T20:00:00Z");
const NOW = Date.parse("2026-11-18T09:00:00Z");
const SITE = "https://scan.example.org";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function f(kind: string, name: string, severity: string) {
  return makeFinding({
    kind,
    severity,
    confidence: "tentative",
    name,
    detail: "<p>server detail</p>",
    background: "<p>Why.</p>",
    remediation: "<p>Fix.</p>",
  });
}

const leaky: HostResult = withPrevious(
  withLogin(
    hostResult({
      host: "vpn.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 12,
      work: 3,
      personal: 1,
      dbRecords: 40,
      findings: [
        f("stealer_logs", "Infostealer records linked to host", "high"),
        f("work_accounts", "Work accounts found in breaches", "high"),
      ],
      checkedAt: AT,
      sources: [
        breachSource("Stealer Logs", "2024-03", 12),
        breachSource("Collection #1", undefined, 3),
      ],
    }),
    { kind: "KNOWN_PATH", label: "FortiGate SSL VPN", path: "/remote/login" },
  ),
  previous(2, 3, 1, 41, AT - 3_600_000),
);
const clean: HostResult = withPrevious(
  withLogin(
    hostResult({
      host: "dev.example.com",
      domain: "example.com",
      status: "CLEAN",
      checkedAt: AT,
    }),
    { kind: "PASSWORD_FORM", label: "Password form", path: "/login" },
  ),
  PREVIOUS_FIRST,
);
const failed: HostResult = withPrevious(
  withLogin(
    hostResult({
      host: "old.example.com",
      domain: "example.com",
      status: "NOT_CHECKED",
      checkedAt: AT,
    }),
    { kind: "HTTP_AUTH", label: "NTLM sign-in", path: "/" },
  ),
  previous(5, 0, 0, 0, AT - 60_000),
);
const found = hostResult({
  host: "new.example.com",
  domain: "example.com",
  status: "FOUND",
});

function exported(rows: readonly HostResult[]): string {
  return exportJson(rows, {
    domain: "example.com",
    inScope: () => true,
    site: SITE,
    version: "0.2.0",
    nowMs: NOW,
  });
}

/** The export with `change` applied to its JSON tree. */
function edited(change: (root: J) => void): string {
  const root = JSON.parse(exported([leaky, clean, failed, found])) as J;
  change(root);
  return JSON.stringify(root);
}

function host(root: J, i: number): J {
  return root.hosts[i] as J;
}

function refusal(json: string, maxHosts?: number): string {
  try {
    importJson(json, NOW, maxHosts);
  } catch (e) {
    expect(e).toBeInstanceOf(ImportRefused);
    return (e as ImportRefused).message;
  }
  throw new Error("the file was not refused");
}

function names(rows: readonly HostResult[]): string[] {
  return rows.map((r) => r.host);
}

describe("results import", () => {
  it("anExportComesBackAsTheSameRowsWithoutServerTexts", () => {
    const back = importJson(exported([leaky, clean, failed, found]), NOW).rows;
    expect(back).toHaveLength(4);
    const v = back[0]!;
    expect([v.host, v.domain, v.status]).toEqual([
      "vpn.example.com",
      "example.com",
      "CHECKED",
    ]);
    expect([v.stealer, v.work, v.personal]).toEqual([12, 3, 1]);
    expect(v.dbRecords).toBe(40);
    expect(v.checkedAt).toBe(AT);
    expect(v.sources).toEqual(leaky.sources);
    expect(v.login).toEqual(leaky.login);
    expect(v.previous).toEqual(leaky.previous);
    expect(hostRisk(v)).toBe("HIGH");
    expect(v.replayed).toBe(false);
    expect(v.findings).toEqual([
      makeFinding({
        kind: "stealer_logs",
        severity: "high",
        confidence: "tentative",
        name: "Infostealer records linked to host",
      }),
      makeFinding({
        kind: "work_accounts",
        severity: "high",
        confidence: "tentative",
        name: "Work accounts found in breaches",
      }),
    ]);
    expect(back[1]).toEqual(clean);
    expect(back[2]).toEqual(failed);
    expect(back[3]).toEqual(found);
  });

  it("anOlderExportWithoutKindsOrPreviousCountsIsRead", () => {
    const old = edited((root) => {
      for (const h of root.hosts as J[]) {
        delete h.previous;
        for (const fi of h.findings as J[]) delete fi.kind;
      }
    });
    const v = importJson(old, NOW).rows[0]!;
    expect(v.previous).toBeUndefined();
    expect(v.findings[0]?.kind).toBeUndefined();
    expect(v.findings[0]?.name).toBe("Infostealer records linked to host");
  });

  it("namesAreNormalizedAsEverywhereElse", () => {
    const json = edited((root) => {
      host(root, 0).host = "VPN.Example.com.";
      host(root, 0).domain = "EXAMPLE.com";
    });
    const v = importJson(json, NOW).rows[0]!;
    expect(v.host).toBe("vpn.example.com");
    expect(v.domain).toBe("example.com");
  });

  it("anythingButAnExportIsRefused", () => {
    expect(refusal("{not json")).toBe("the file is not JSON");
    expect(refusal("[1, 2]")).toBe(
      "the file is not a Hirdman Radar JSON export",
    );
    expect(refusal('{"tool": "Other", "hosts": []}')).toBe(
      "the file is not a Hirdman Radar JSON export",
    );
    expect(refusal('{"hosts": []}')).toBe(
      "the file is not a Hirdman Radar JSON export",
    );
    expect(refusal('{"tool": "Hirdman Radar"}')).toBe(
      "the file has no host list",
    );
    expect(refusal("  ")).toBe("the file is empty");
  });

  it("theTriageOfAnExportIsCheckedButNeverTakenIn", () => {
    const json = edited((root) => {
      host(root, 0).triage = "done";
      host(root, 0).note = "Looked at it.";
    });
    expect(importJson(json, NOW).rows[0]?.triage).toEqual(TRIAGE_NONE);
    expect(
      refusal(edited((root) => (host(root, 0).triage = "postponed"))),
    ).toBe("host 1 (vpn.example.com): triage is not a status");
    expect(refusal(edited((root) => (host(root, 0).note = 5)))).toBe(
      "host 1 (vpn.example.com): note is not text",
    );
  });

  it("unknownFieldsAreRefusedWithTheirPlace", () => {
    expect(refusal(edited((root) => (root.extra = 1)))).toBe(
      'unknown field "extra"',
    );
    expect(refusal(edited((root) => (host(root, 1).script = "x")))).toBe(
      'host 2 (dev.example.com): unknown field "script"',
    );
    expect(
      refusal(edited((root) => (host(root, 0).findings[0].detail = "<b>"))),
    ).toBe('host 1 (vpn.example.com): finding 1: unknown field "detail"');
    expect(
      refusal(edited((root) => (host(root, 0).breach_sources[0].url = "x"))),
    ).toBe('host 1 (vpn.example.com): breach_sources: unknown field "url"');
    expect(
      refusal(edited((root) => (host(root, 0).login_page.html = "x"))),
    ).toBe('host 1 (vpn.example.com): login_page: unknown field "html"');
    expect(refusal(edited((root) => (host(root, 0).previous.risk = "x")))).toBe(
      'host 1 (vpn.example.com): previous: unknown field "risk"',
    );
    const longName = "x".repeat(500);
    expect(refusal(edited((root) => (root[longName] = 1)))).toBe(
      `unknown field "${"x".repeat(40)}..."`,
    );
  });

  it("countsMustBeWholeAndNotNegative", () => {
    const not = "is not a whole number of 0 or more";
    const at = "host 1 (vpn.example.com): ";
    expect(refusal(edited((root) => (host(root, 0).stealer = -1)))).toBe(
      `${at}stealer ${not}`,
    );
    expect(refusal(edited((root) => (host(root, 0).work_accounts = 1.5)))).toBe(
      `${at}work_accounts ${not}`,
    );
    expect(
      refusal(edited((root) => (host(root, 0).personal_accounts = "3"))),
    ).toBe(`${at}personal_accounts ${not}`);
    expect(
      refusal(edited((root) => (host(root, 0).stealer = 3_000_000_000))),
    ).toBe(`${at}stealer ${not}`);
    expect(refusal(edited((root) => delete host(root, 0).db_records))).toBe(
      `${at}db_records is missing`,
    );
    expect(
      refusal(edited((root) => (host(root, 0).breach_sources[0].count = -2))),
    ).toBe(`${at}breach_sources: count ${not}`);
    expect(
      refusal(edited((root) => (host(root, 0).previous.db_records = -2))),
    ).toBe(`${at}previous: db_records ${not}`);
    expect(refusal(edited((root) => (host(root, 2).stealer = 4)))).toBe(
      "host 3 (old.example.com): a failed check has no counts",
    );
    expect(refusal(edited((root) => host(root, 3).findings.push({})))).toBe(
      "host 4 (new.example.com): a host not checked yet has no findings",
    );
  });

  it("namesStatusesAndTimesMustBeValid", () => {
    const at = "host 1 (vpn.example.com): ";
    expect(refusal(edited((root) => (host(root, 0).host = "10.0.0.1")))).toBe(
      'host 1: host "10.0.0.1" is not a host name',
    );
    expect(
      refusal(edited((root) => (host(root, 0).domain = "example.org"))),
    ).toBe(`${at}host is not under its domain example.org`);
    expect(refusal(edited((root) => (host(root, 0).status = "Hacked")))).toBe(
      `${at}unknown status "Hacked"`,
    );
    expect(refusal(edited((root) => (host(root, 0).status = "clean")))).toBe(
      `${at}status says nothing found but the host has findings`,
    );
    expect(refusal(edited((root) => (host(root, 1).status = "leaks")))).toBe(
      "host 2 (dev.example.com): status says leaks found but the host has no findings",
    );
    expect(
      refusal(edited((root) => (host(root, 0).checked_at = "yesterday"))),
    ).toBe(`${at}checked_at is not a time`);
    expect(
      refusal(
        edited((root) => (host(root, 0).checked_at = "2027-01-01T00:00:00Z")),
      ),
    ).toBe(`${at}checked_at is in the future`);
    expect(
      refusal(
        edited((root) => (host(root, 0).login_page.type = "<img src=x>")),
      ),
    ).toBe(`${at}login_page is not one the plugin writes`);
    expect(
      refusal(edited((root) => (host(root, 0).login_page.type = "owa"))),
    ).toBe(`${at}login_page is not one the plugin writes`);
    expect(refusal(edited((root) => (host(root, 0).risk = "total")))).toBe(
      `${at}risk is not a risk`,
    );
    expect(refusal(edited((root) => (host(root, 0).in_scope = "yes")))).toBe(
      `${at}in_scope is not true or false`,
    );
    expect(refusal(edited((root) => (host(root, 0).findings = "x")))).toBe(
      `${at}findings is not a list`,
    );
    expect(
      refusal(edited((root) => (host(root, 0).findings[0].name = []))),
    ).toBe(`${at}finding 1: name is not text`);
    expect(
      refusal(
        edited((root) => (host(root, 0).findings[0].name = "n".repeat(2000))),
      ),
    ).toBe(`${at}finding 1: name is too long`);
    expect(refusal(edited((root) => (root.hosts[1] = [])))).toBe(
      "host 2 is not an object",
    );
    expect(refusal(edited((root) => (root.note = {})))).toBe(
      "note is not text",
    );
  });

  it("sizeAndHostCountAreCapped", () => {
    expect(refusal(exported([leaky, clean, failed]), 2)).toBe(
      "the file has more than 2 hosts",
    );
    const big = " ".repeat(IMPORT_MAX_CHARS + 1);
    expect(refusal(big)).toBe("the file is too large");
  });

  it("textFromTheFileIsTextInIssues", () => {
    const json = edited((root) => {
      host(root, 0).findings[0].name = "<script>alert(1)</script>";
      host(root, 0).breach_sources[0].name = "<img src=x onerror=alert(1)>";
    });
    const v = importJson(json, NOW).rows[0]!;
    // Translated: a Caido finding is plain text with the angle brackets as entities, where the Burp issue was escaped HTML.
    const planned = planFindings(v, true, {
      auto: true,
      includeOutOfScope: false,
      lowest: "LOW",
      site: SITE,
    });
    expect(planned.length).toBeGreaterThan(0);
    for (const p of planned) {
      expect(problem(p.description), p.description).toBeUndefined();
      expect(p.description).not.toContain("<img");
      expect(p.description).not.toContain("<script");
    }
    expect(
      planned.some((p) =>
        p.description.includes("&lt;img src=x onerror=alert(1)&gt;"),
      ),
    ).toBe(true);
  });

  // Codes, schema, aliases

  /** The export as 0.2 wrote it: no schema, labels in place of codes. */
  function asVersion02(root: J): void {
    delete root.schema;
    const statusOf: Record<
      string,
      "FOUND" | "CHECKED" | "CLEAN" | "NOT_CHECKED"
    > = {
      found: "FOUND",
      leaks: "CHECKED",
      clean: "CLEAN",
    } as never;
    for (const h of root.hosts as J[]) {
      h.status = hostStatusLabel(statusOf[h.status as string] ?? "NOT_CHECKED");
      if (h.risk !== null) {
        h.risk = riskLabel((h.risk as string).toUpperCase() as "HIGH");
      }
      if (h.login_page !== null && h.login_page !== undefined) {
        const page = exportedLoginPage(
          h.login_page.type as string,
          h.login_page.path as string,
          false,
        ) as LoginPage;
        h.login_page.type = page.label;
      }
    }
  }

  it("theJsonCarriesCodesAndTheSchema", () => {
    const root = JSON.parse(exported([leaky, clean, failed, found])) as J;
    expect(root.schema).toBe(2);
    expect([0, 1, 2, 3].map((i) => host(root, i).status)).toEqual([
      "leaks",
      "clean",
      "failed",
      "found",
    ]);
    expect(host(root, 0).risk).toBe("high");
    expect(host(root, 0).login_page.type).toBe("fortigate_vpn");
  });

  it("anExportOf02ReadsItsLabelsAsAliases", () => {
    const old = edited(asVersion02);
    expect(old).not.toContain('"schema"');
    expect(
      old.includes("Checked (leaks found)") &&
        old.includes('"High"') &&
        old.includes("FortiGate SSL VPN"),
    ).toBe(true);
    const imported = importJson(old, NOW);
    expect(names(imported.rows)).toEqual(names([leaky, clean, failed, found]));
    expect(imported.rows[1]).toEqual(clean);
    expect(imported.rows[2]).toEqual(failed);
    expect(imported.rows[3]).toEqual(found);
    expect(imported.rows[0]?.login).toEqual(leaky.login);
    expect(hostRisk(imported.rows[0]!)).toBe("HIGH");
    expect(imported.skipped).toBe(0);
  });

  it("aLabelIsOnlyAnAliasInAFileWithoutASchemaAndACodeOnlyWithOne", () => {
    const at = "host 1 (vpn.example.com): ";
    expect(
      refusal(
        edited((root) => (host(root, 0).status = "Checked (leaks found)")),
      ),
    ).toBe(`${at}unknown status "Checked (leaks found)"`);
    expect(refusal(edited((root) => (host(root, 0).risk = "High")))).toBe(
      `${at}risk is not a risk`,
    );
    expect(
      refusal(
        edited((root) => (host(root, 0).login_page.type = "FortiGate SSL VPN")),
      ),
    ).toBe(`${at}login_page is not one the plugin writes`);
    expect(
      refusal(
        edited((root) => {
          asVersion02(root);
          host(root, 0).status = "leaks";
        }),
      ),
    ).toBe(`${at}unknown status "leaks"`);
    expect(
      refusal(
        edited((root) => {
          asVersion02(root);
          host(root, 0).risk = "high";
        }),
      ),
    ).toBe(`${at}risk is not a risk`);
  });

  it("theSchemaMustBeAWholeNumberOfTwoOrMore", () => {
    for (const bad of [1, 0, -3, 2.5, "2", [], null]) {
      expect(refusal(edited((root) => (root.schema = bad))), String(bad)).toBe(
        "schema is not a whole number of 2 or more",
      );
    }
  });

  it("aNewerSchemaWithAnUnknownTriageStatusStillImports", () => {
    const json = edited((root) => {
      root.schema = 3;
      host(root, 0).triage = "postponed";
    });
    expect(importJson(json, NOW).rows).toHaveLength(4);
  });

  it("aFileOfANewerSchemaSkipsUnknownFieldsAndListsThem", () => {
    const json = edited((root) => {
      root.schema = 3;
      root.extra = 1;
      host(root, 0).importance = {};
      host(root, 0).findings[0].detail = "<b>";
      host(root, 0).breach_sources[0].url = "x";
      host(root, 0).login_page.html = "x";
      host(root, 0).previous.risk = "x";
    });
    const imported = importJson(json, NOW);
    expect(names(imported.rows)).toEqual(names([leaky, clean, failed, found]));
    expect(imported.rows[1]).toEqual(clean);
    expect(imported.rows[0]?.login).toEqual(leaky.login);
    expect(imported.skipped).toBe(6);
    expect(imported.notes).toEqual([
      'unknown field "extra"',
      'host 1 (vpn.example.com): unknown field "importance"',
      'host 1 (vpn.example.com): login_page: unknown field "html"',
      'host 1 (vpn.example.com): finding 1: unknown field "detail"',
      'host 1 (vpn.example.com): breach_sources: unknown field "url"',
      'host 1 (vpn.example.com): previous: unknown field "risk"',
    ]);
  });

  it("aFileOfANewerSchemaSkipsRowsWithAnUnknownStatusOrRisk", () => {
    const json = edited((root) => {
      root.schema = 4;
      host(root, 0).status = "archived";
      host(root, 0).secret = 1;
      host(root, 1).risk = "critical";
    });
    const imported = importJson(json, NOW);
    expect(names(imported.rows)).toEqual([
      "old.example.com",
      "new.example.com",
    ]);
    expect(imported.skipped).toBe(2);
    expect(imported.notes).toEqual([
      'host 1 (vpn.example.com): unknown status "archived"',
      "host 2 (dev.example.com): risk is not a risk",
    ]);
  });

  it("aFileOfANewerSchemaKeepsARowWhoseLoginPageTypeIsUnknownWithoutIt", () => {
    const json = edited((root) => {
      root.schema = 3;
      host(root, 0).login_page.type = "okta_sso";
    });
    const imported = importJson(json, NOW);
    expect(imported.rows).toHaveLength(4);
    expect(imported.rows[0]?.login).toBeUndefined();
    expect(imported.rows[0]?.sources).toEqual(leaky.sources);
    expect(imported.rows[1]).toEqual(clean);
    expect(imported.skipped).toBe(1);
    expect(imported.notes).toEqual([
      "host 1 (vpn.example.com): login_page is not one this version knows, left out",
    ]);
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 0).login_page.type = [];
        }),
      ),
    ).toBe("host 1 (vpn.example.com): login_page: type is not text");
    expect(
      refusal(edited((root) => (host(root, 0).login_page.type = "okta_sso"))),
    ).toBe("host 1 (vpn.example.com): login_page is not one the plugin writes");
  });

  it("aKnownLoginTypeWithAnInvalidPathRefusesEvenInANewerFile", () => {
    for (const [type, path] of [
      ["basic", "/a\nb"],
      ["owa", "/remote/login"],
      ["password_form", "no-slash"],
    ] as const) {
      expect(
        refusal(
          edited((root) => {
            root.schema = 3;
            const l = host(root, 0).login_page as J;
            l.type = type;
            l.path = path;
          }),
        ),
        `${type} ${path}`,
      ).toBe(
        "host 1 (vpn.example.com): login_page is not one the plugin writes",
      );
    }
  });

  const LOGIN_PATHS = new Map<string, string>([
    ["password_form", "/login"],
    ["basic", "/"],
    ["ntlm", "/admin/"],
    ["negotiate", "/"],
    ["digest", "/"],
    ["adfs", "/adfs/ls/"],
    ["owa", "/owa/"],
    ["ecp", "/ecp/"],
    ["fortigate_vpn", "/remote/login"],
    ["cisco_anyconnect", "/+cscoe+/"],
    ["ivanti_vpn", "/dana-na/"],
    ["globalprotect", "/global-protect/"],
    ["citrix_gateway", "/logon/logonpoint/"],
    ["f5_apm", "/my.policy"],
    ["keycloak", "/auth/realms/"],
    ["rdweb", "/rdweb/"],
    ["wordpress", "/wp-login.php"],
    ["cas", "/cas/login"],
    ["gitlab", "/users/sign_in"],
    ["jira", "/login.jsp"],
    ["confluence", "/login.action"],
    ["sonicwall_vpn", "/cgi-bin/welcome"],
    ["sophos", "/userportal/"],
    ["checkpoint_vpn", "/sslvpn/login/"],
    ["vmware_horizon", "/portal/webclient/"],
    ["zimbra", "/zimbra/"],
    ["jenkins", "/login"],
    ["entra_id", "/portal/"],
    ["okta", "/"],
    ["google", "/app/"],
  ]);

  it("everyLoginCodeAndEveryRiskSurvivesExportThenImport", () => {
    expect(
      new Set(loginPageCodes().values()),
      "a new login code needs a path here",
    ).toEqual(new Set(LOGIN_PATHS.keys()));
    const rows: HostResult[] = [];
    let i = 0;
    for (const [code, path] of LOGIN_PATHS) {
      const page = exportedLoginPage(code, path, false);
      if (page === undefined) throw new Error(code);
      rows.push(
        hostResult({
          host: `h${i++}.example.com`,
          domain: "example.com",
          status: "CLEAN",
          checkedAt: AT,
          login: page,
        }),
      );
    }
    for (const severity of ["low", "medium", "high"]) {
      rows.push(
        hostResult({
          host: `r${i++}.example.com`,
          domain: "example.com",
          status: "CHECKED",
          stealer: 1,
          dbRecords: 1,
          findings: [
            makeFinding({
              kind: "stealer_logs",
              severity,
              confidence: "tentative",
              name: "Leak",
            }),
          ],
          checkedAt: AT,
        }),
      );
    }
    const back = importJson(exported(rows), NOW).rows;
    expect(back).toEqual(rows);
    expect(back.slice(rows.length - 3).map(hostRisk)).toEqual([
      "LOW",
      "MEDIUM",
      "HIGH",
    ]);
  });

  it("aFileOfSchema2StillRefusesWhatItDoesNotKnow", () => {
    expect(refusal(edited((root) => (host(root, 0).status = "archived")))).toBe(
      'host 1 (vpn.example.com): unknown status "archived"',
    );
    expect(refusal(edited((root) => (root.extra = 1)))).toBe(
      'unknown field "extra"',
    );
  });

  it("aNewerSchemaKeepsEveryCheckOfTheKnownFields", () => {
    const at = "host 1 (vpn.example.com): ";
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 0).stealer = -1;
        }),
      ),
    ).toBe(`${at}stealer is not a whole number of 0 or more`);
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 0).domain = "example.org";
        }),
      ),
    ).toBe(`${at}host is not under its domain example.org`);
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 0).findings[0].name = "n".repeat(2000);
        }),
      ),
    ).toBe(`${at}finding 1: name is too long`);
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 0).status = [];
        }),
      ),
    ).toBe(`${at}status is not text`);
    expect(
      refusal(
        edited((root) => (root.schema = 3)),
        2,
      ),
    ).toBe("the file has more than 2 hosts");
    expect(refusal('{"tool": "Hirdman Radar", "schema": 3}')).toBe(
      "the file has no host list",
    );
  });

  it("onlyAFewNotesAreKeptButEveryOneIsCounted", () => {
    const json = edited((root) => {
      root.schema = 3;
      for (const h of root.hosts as J[]) {
        for (let i = 0; i < 20; i++) h[`new${i}`] = i;
      }
    });
    const imported = importJson(json, NOW);
    expect(imported.skipped).toBe(80);
    expect(imported.notes).toHaveLength(IMPORT_MAX_NOTES);
  });

  // Duplicates and the clock

  it("aHostThatRepeatsRefusesTheFileInEveryMode", () => {
    const again = "host 3 repeats host 1";
    expect(
      refusal(edited((root) => (host(root, 2).host = "vpn.example.com"))),
    ).toBe(again);
    expect(
      refusal(edited((root) => (host(root, 2).host = "VPN.example.com."))),
      "after normalizing",
    ).toBe(again);
    expect(
      refusal(
        edited((root) => {
          asVersion02(root);
          host(root, 2).host = "vpn.example.com";
        }),
      ),
    ).toBe(again);
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 2).host = "vpn.example.com";
        }),
      ),
    ).toBe(again);
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 0).status = "archived";
          host(root, 2).host = "vpn.example.com";
        }),
      ),
      "a skipped row still counts",
    ).toBe(again);
  });

  it("aCheckTimeBeyondFiveMinutesAheadIsRefusedInEveryMode", () => {
    const later = iso(NOW + 6 * 60_000);
    const edge = iso(NOW + 5 * 60_000);
    expect(
      importJson(
        edited((root) => (host(root, 0).checked_at = edge)),
        NOW,
      ).rows[0]?.checkedAt,
    ).toBe(NOW + 300_000);
    const msg = "host 1 (vpn.example.com): checked_at is in the future";
    expect(refusal(edited((root) => (host(root, 0).checked_at = later)))).toBe(
      msg,
    );
    expect(
      refusal(
        edited((root) => {
          asVersion02(root);
          host(root, 0).checked_at = later;
        }),
      ),
    ).toBe(msg);
    expect(
      refusal(
        edited((root) => {
          root.schema = 3;
          host(root, 0).checked_at = later;
        }),
      ),
    ).toBe(msg);
    expect(
      refusal(edited((root) => (host(root, 0).previous.checked_at = later))),
    ).toBe("host 1 (vpn.example.com): previous: checked_at is in the future");
  });

  // Strict JSON (idea 091)

  it("jsonThatIsNotStrictIsRefused", () => {
    const notJson = "the file is not JSON";
    const ok = exported([clean]);
    expect(refusal(ok.replace("{", "{ // a comment\n"))).toBe(notJson);
    expect(refusal(ok.replace("{", "{ /* a comment */"))).toBe(notJson);
    expect(refusal(ok.replace('"Hirdman Radar"', "'Hirdman Radar'"))).toBe(
      notJson,
    );
    expect(refusal(ok.replace('"db_records": 0', '"db_records": NaN'))).toBe(
      notJson,
    );
    expect(refusal(ok.replace('"tool"', "tool"))).toBe(notJson);
    expect(refusal(ok.replace('"stealer": 0', '"stealer": 0,'))).toBe(notJson);
    expect(refusal(`${ok} {}`)).toBe(notJson);
    expect(refusal(`# comment\n${ok}`)).toBe(notJson);
  });

  it("theLimitsThemselvesAreAccepted", () => {
    const blank = " ".repeat(IMPORT_MAX_CHARS);
    expect(refusal(blank)).toBe("the file is empty");
    expect(importJson(exported([leaky, clean]), NOW, 2).rows).toHaveLength(2);
    const note = "n".repeat(IMPORT_MAX_TEXT);
    expect(
      importJson(
        edited((root) => (root.note = note)),
        NOW,
      ).rows,
    ).toHaveLength(4);
    expect(refusal(edited((root) => (root.note = `${note}n`)))).toBe(
      "note is too long",
    );
  });

  it("aCountReachesTheIntLimitAndNotOneMore", () => {
    const top = importJson(
      edited((root) => (host(root, 0).stealer = 2_147_483_647)),
      NOW,
    ).rows[0]!;
    expect(top.stealer).toBe(2_147_483_647);
    expect(
      refusal(edited((root) => (host(root, 0).stealer = 2_147_483_648))),
    ).toBe(
      "host 1 (vpn.example.com): stealer is not a whole number of 0 or more",
    );
  });

  it("aNameInAMessageIsCutPastFortyCharacters", () => {
    const forty = "!".repeat(40);
    const edge = refusal(edited((root) => (host(root, 0).domain = forty)));
    expect(edge).toContain(`"${forty}" is not a host name`);
    const cut = refusal(edited((root) => (host(root, 0).domain = `${forty}!`)));
    expect(cut).toContain(`"${forty}..." is not a host name`);
  });

  // Added for Caido.
  it("Burp 0.3.0 import rules accept a Caido export", () => {
    const text = exported([leaky, clean, failed, found]);
    // Strict schema-2 mode: unknown fields are refused, so a clean read means the export is exactly Burp's.
    expect((JSON.parse(text) as J).schema).toBe(2);
    const imported = importJson(text, NOW);
    expect(imported.notes).toEqual([]);
    expect(imported.skipped).toBe(0);
    expect(imported.rows).toHaveLength(4);
    expect(imported.domain).toBe("example.com");
  });

  it("a file with an extra top-level field such as app is refused by the strict schema-2 rules", () => {
    expect(refusal(edited((root) => (root.app = "caido")))).toBe(
      'unknown field "app"',
    );
  });

  it("a count past the exact range of a number is refused", () => {
    const text = exported([leaky]).replace(
      '"db_records": 40',
      '"db_records": 9007199254740993',
    );
    expect(refusal(text)).toBe(
      "host 1 (vpn.example.com): db_records is not a whole number of 0 or more",
    );
  });

  it("an import of the first previous check keeps it a first check", () => {
    const back = importJson(exported([clean]), NOW).rows[0]!;
    expect(back.previous).toEqual(PREVIOUS_FIRST);
    expect(triage("NEW", "")).toEqual(back.triage);
  });
});
