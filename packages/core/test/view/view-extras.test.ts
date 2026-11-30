import { describe, expect, it } from "vitest";

import {
  breachSource,
  cardLine,
  type ColumnId,
  COLUMNS,
  DOMAIN_HISTORY_EMPTY,
  domainCard,
  domainHistory,
  HEADER_TIPS,
  historyEntry,
  ResultStore,
  summaryLine,
} from "../../src/index";
import { checked, D, leak, notChecked } from "../support/view-samples";

describe("card line", () => {
  it("theCardLineAddsTheTrendAndTheTopSourcesOnTheirOwnLines", () => {
    const store = new ResultStore();
    checked(
      store,
      "a.example.com",
      1,
      0,
      0,
      0,
      0,
      [leak("high")],
      [breachSource("Stealer Logs", "2024-03", 7)],
    );
    const card = domainCard({
      emails: 120,
      urls: 45,
      risk: "high",
      found: 612,
      checked: 400,
    });
    const history = domainHistory([
      historyEntry(Date.parse("2026-08-01T10:00:00Z"), 1, 1, 1, 4, 0, 0, 0),
      historyEntry(Date.parse("2026-11-01T10:00:00Z"), 1, 1, 1, 9, 0, 0, 0),
    ]);
    const lines = cardLine(D, store.domain(D), card, history).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      "example.com: 120 emails and 45 URLs in breached databases, risk High. 612 subdomains found, 400 checked.",
    );
    expect(lines[1]!.startsWith("Trend over 2 checks")).toBe(true);
    expect(lines[2]).toBe(
      "Top sources: Stealer Logs (2024-03): 1 host, 7 records. One record may count for several hosts.",
    );
  });

  it("aDomainWithNoCardHistoryOrSourcesHasNoCardLine", () => {
    const store = new ResultStore();
    checked(store, "a.example.com", 0, 0, 0, 0, 0);
    expect(cardLine(D, store.domain(D), undefined, DOMAIN_HISTORY_EMPTY)).toBe(
      "",
    );
  });
});

describe("summary line", () => {
  it("summaryCountsLeaksAndUnchecked", () => {
    const store = new ResultStore();
    checked(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    checked(store, "b.example.com", 0, 0, 0, 0, 0);
    notChecked(store, "c.example.com");
    expect(summaryLine(D, store.domain(D))).toBe(
      "3 hosts, 1 with leaks, 1 failed",
    );
    // The whole domain, whatever the filter: the function takes no filter.
    store.found(D, ["d.example.com", "e.example.com"]);
    expect(summaryLine(D, store.domain(D))).toBe(
      "5 hosts, 1 with leaks, 2 not checked yet, 1 failed",
    );
  });

  it("summaryOmitsZeroNotCheckedAndSaysOneHost", () => {
    const store = new ResultStore();
    checked(store, "b.example.com", 0, 0, 0, 0, 0);
    expect(summaryLine(D, store.domain(D))).toBe("1 host, 0 with leaks");
    expect(summaryLine(undefined, [])).toBe("");
  });
});

/** The Java header tips in the Java column order, with the replacements of the port. */
const JAVA_ORDER: readonly ColumnId[] = [
  "Host",
  "Start",
  "Risk",
  "Scope",
  "Type",
  "Infostealer",
  "Work",
  "Host logins",
  "DB",
  "Change",
  "Latest breach",
  "Login page",
  "Findings",
  "Traffic",
  "Triage",
  "Status",
];

describe("header tips", () => {
  it("headersExplainTheirColumns", () => {
    const expected: (string | undefined)[] = [
      undefined,
      "Where to start, P1 first: a score from the login page seen in Caido (VPN, sign-on or remote access 3, other known product or HTTP auth 2, password form 1), Infostealer 3, Work 2 and Host logins 1, a breach in the last 12 months 1 and the server's top importance 2. Worked out here, not saved or sent. Hover a cell for the reasons. The table starts in this order, hosts in scope first.",
      "Highest severity among the host's findings.",
      "In or out of Caido's target scope.",
      "How important the server finds the subdomain. Remote access: mail, owa, vpn, sso, auth, login, adfs, citrix, rdp. Business systems: admin, git, jira, confluence, wiki, crm, erp, portal, jenkins, grafana, intranet. API/dev: api, dev, test, stage, uat, beta, demo. Other: the rest. The server reads every part of the name and takes the highest, so wiki-dev is Business systems. Empty when the server did not say.",
      "Infostealer log records that mention the host.",
      "Breach records with work email addresses.",
      "Breach records with credentials for a site on this host, whoever they belong to. For a public service these are its users.",
      "Records in breached databases that mention the host, with an email or a URL.",
      "Counts up or down since the host's previous check; new: a first check that found leaks. Hover a cell for the previous counts.",
      "Newest known breach date among the 10 largest breach sources. Infostealer logs, database records and some sources have no date, so newer leaks may exist. Hover a cell for the sources.",
      "A login page seen in Caido traffic for this host.",
      "Findings of Medium severity or higher that Caido holds for the host, not counting this plugin's own. Read from Caido when the domain is shown, then kept up to date from the scanner. Not saved.",
      "Whether Caido has traffic for the host: yes after a request passed Caido or the Sitemap holds a response, no when it holds none, blank until Caido was asked. Worked out here, not saved.",
      "Your own status for the host, as in Caido's Organizer: New, In progress, Done, Ignored or Reported. Press F2 on the cell or use the right-click menu to change it and to add a note; hover a cell to read the note. Saved in the project and in the JSON export, never sent to the server.",
      "Hover a cell for the time of the last check.",
    ];
    expect(JAVA_ORDER.map((c) => HEADER_TIPS[c])).toEqual(expected);
  });

  it("everyColumnIsKnownToTheTips", () => {
    expect([...JAVA_ORDER].sort()).toEqual([...COLUMNS].sort());
    for (const tip of Object.values(HEADER_TIPS)) {
      expect(tip ?? "").not.toContain("—");
      expect(tip ?? "").not.toMatch(/Burp/);
    }
  });
});
