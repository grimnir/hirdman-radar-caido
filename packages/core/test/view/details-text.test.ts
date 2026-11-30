import { describe, expect, it } from "vitest";

import {
  breachSource,
  DETAILS_NONE,
  DetailsModel,
  detailsText,
  type Finding,
  type HostResult,
  hostResult,
  finding as makeFinding,
  previous,
  triage,
} from "../../src/index";

const AT = Date.parse("2026-11-17T14:02:33Z");
const EARLIER = Date.parse("2026-11-10T08:00:00Z");
const MIN = 60_000;

function leaky(): HostResult {
  const f = makeFinding({
    kind: "stealer",
    severity: "high",
    confidence: "firm",
    name: "Infostealer records linked to host",
    detail:
      "<p>Found <b>12</b> records &amp; more.</p><script>alert(1)</script>",
    background: "<p>Background.</p>",
    remediation: "<p>Reset the passwords.</p><ul><li>End sessions</li></ul>",
    review: "Review the sign-ins first.",
  });
  return hostResult({
    host: "vpn.example.com",
    domain: "example.com",
    status: "CHECKED",
    stealer: 12,
    work: 3,
    personal: 1,
    dbRecords: 40,
    findings: [f],
    checkedAt: AT,
    sources: [
      breachSource("Stealer Logs", "2024-03", 12),
      breachSource("Collection One", undefined, 3),
    ],
    login: {
      kind: "KNOWN_PATH",
      label: "FortiGate SSL VPN",
      path: "/remote/login",
    },
    replayed: false,
    previous: previous(10, 3, 2, 35, EARLIER),
    triage: triage("IN_PROGRESS", "Asked the client."),
  });
}

describe("details text", () => {
  it("theTextHoldsEverythingTheRowKnowsAsPlainLines", () => {
    const text = detailsText(leaky(), AT);
    expect(text.startsWith("vpn.example.com: High risk.\n")).toBe(true);
    expect(text).toContain(
      "Login page seen in traffic: FortiGate SSL VPN at /remote/login.",
    );
    expect(text).toContain("Breach sources\n");
    expect(text).toContain("Stealer Logs");
    expect(text).toContain("2024-03");
    expect(text).toContain("Collection One");
    expect(text).toContain("no date");
    expect(text).toContain(
      "Previous check 2026-11-10 08:00 UTC: Infostealer 10, Work 3, Host logins 2, DB records 35.",
    );
    expect(text).toContain("Triage: In progress\nNote: Asked the client.");
    expect(text).toContain("Review: Review the sign-ins first.");
  });

  it("theBreachSourcesAreAColumnTable", () => {
    const sp = (n: number): string => " ".repeat(n);
    expect(detailsText(leaky(), AT)).toContain(
      `Breach sources\nSource${sp(11)}Records  Date\nStealer Logs${sp(10)}12  2024-03\nCollection One${sp(9)}3  no date`,
    );
  });

  it("serverDetailAndRemediationAreShownAsPlainTextNeverAsHtml", () => {
    const text = detailsText(leaky(), AT);
    expect(text).toContain(
      "Detail: Found 12 records & more.\n\n<script>alert(1)</script>",
    );
    expect(text).toContain(
      "Remediation: Reset the passwords.\n\n- End sessions",
    );
    expect(text).not.toContain("<p>");
    expect(text).not.toContain("<b>");
    expect(text).not.toContain("<ul>");
    expect(text.toLowerCase()).not.toContain("<html");
  });

  it("aFoundHostAndATriagelessHostSayLittle", () => {
    const found = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "FOUND",
    });
    const text = detailsText(found, AT);
    expect(text).toBe(
      "a.example.com was found as a subdomain of example.com and is not checked yet.\n\nTriage: New",
    );
    expect(text).not.toContain("Breach sources");
    expect(text).not.toContain("Review:");
  });

  it("textFromTheServerIsOneLineWhereItNamesThings", () => {
    const f: Finding = makeFinding({
      kind: "k",
      severity: "high",
      confidence: "firm",
      name: "Name",
    });
    const r = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      findings: [f],
      checkedAt: AT,
      sources: [{ name: "Bad\nName\tHere", date: "2024", count: 1 }],
    });
    const text = detailsText(r, AT);
    expect(text).toContain("Bad Name Here");
    expect(text).not.toContain("Bad\nName");
  });

  it("theMessageOfTheHcServiceIsNotPartOfAnyRow", () => {
    // The warning's text is in a ServerEvent, never in a HostResult, so no details text can carry it.
    for (const key of Object.keys(leaky())) {
      expect(key.toLowerCase()).not.toContain("message");
    }
  });
});

function saved(stealer: number): HostResult {
  return hostResult({
    host: "vpn.example.com",
    domain: "example.com",
    status: "CHECKED",
    stealer,
    checkedAt: AT,
    replayed: true,
  });
}

describe("details pane text", () => {
  it("theSameRowAgainKeepsTheTextAndTheSelectionAsTimePasses", () => {
    const pane = new DetailsModel();
    expect(pane.text).toBe(DETAILS_NONE);
    pane.show([saved(3)], AT + 5 * MIN);
    const shown = pane.text;
    expect(shown).toContain("Checked 5 min ago");
    const again = pane.show([saved(3)], AT + 9 * MIN);
    expect(again.changed).toBe(false);
    expect(pane.text).toBe(shown);
  });

  it("aChangedRowGetsTheNewTextWithTheTimeNow", () => {
    const pane = new DetailsModel();
    pane.show([saved(3)], AT + 5 * MIN);
    const next = pane.show([saved(4)], AT + 9 * MIN);
    expect(next.changed).toBe(true);
    expect(next.resetCaret).toBe(false);
    expect(pane.text).toContain("Infostealer: 4.");
    expect(pane.text).toContain("Checked 9 min ago");
  });

  it("anotherHostStartsAtTheTop", () => {
    const pane = new DetailsModel();
    pane.show([saved(3)], AT + MIN);
    const other = hostResult({
      host: "b.example.com",
      domain: "example.com",
      status: "FOUND",
    });
    expect(pane.show([other], AT + MIN).resetCaret).toBe(true);
  });

  it("noneOrSeveralRowsSayWhatToDo", () => {
    const pane = new DetailsModel();
    pane.show([saved(3)], AT);
    pane.show([], AT);
    expect(pane.text).toBe("Select a host to see its details.");
    pane.show([saved(3), saved(4)], AT);
    expect(pane.text).toBe(
      "2 hosts selected. Select one host to see its details.",
    );
    pane.show([saved(1), saved(2), saved(3)].slice(0, 1), AT);
    expect(pane.text).toContain("vpn.example.com");
  });
});

describe("details text of long server text", () => {
  it("aLongRemediationAndAMarkdownHeavyDetailAreShownWhole", () => {
    const remediation = `${"step ".repeat(1000)}LAST`;
    const detail = `${"a_b*c ".repeat(300)}TAIL`;
    const f = makeFinding({
      kind: "k",
      severity: "high",
      confidence: "firm",
      name: "Name",
      detail,
      remediation: `<p>${remediation}</p>`,
    });
    const r = hostResult({
      host: "a.example.com",
      domain: "example.com",
      status: "CHECKED",
      stealer: 1,
      findings: [f],
      checkedAt: AT,
    });
    const text = detailsText(r, AT);
    expect(text).toContain(`Detail: ${detail}\n`);
    expect(text).toContain(`Remediation: ${remediation}\n`);
  });
});
