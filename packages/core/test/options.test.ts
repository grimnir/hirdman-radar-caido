import { describe, expect, it } from "vitest";

import {
  DEFAULT_OPTIONS,
  findingOptions,
  LOWEST_LEVELS,
  type Options,
  readOptions,
  riskLabel,
  serverHost,
  serverUrlProblem,
  SETTING_LABELS,
  SETTINGS_DESCRIPTION,
} from "../src/index";

// Ports Java OptionsTest and the name, default and wording cases of RadarSettingsTest. Caido's Options has no
// addToSiteMap (Caido cannot add subdomains to its Sitemap) and no offForProject: the Private switch is per project in
// ProjectSwitch. Verify TLS became directTls, "Direct connection with certificate check".
// not ported: theRadarIsOnUnlessTheProjectTurnsItOff (offForProject is not part of Options; ProjectSwitch tests cover it).
// not ported: theProjectSwitchTurnsJobsAndTrafficChecksOffForThisProjectOnly (the Private switch is ProjectSwitch's).
// not ported: communityEditionHasNoIssueSettings (Burp edition plumbing; every Caido has findings).
// not ported: professionalShowsEverySetting (Burp's settings panel builder; the Caido settings page has its own test).
// not ported: oneSettingsPanelBecauseBurpTakesOnlyOne (Burp settings panel registration).
// not ported: singleReadsForHotPaths (Burp's panel reads; the backend keeps the options in memory).
// not ported: everyLabelFitsBurpsStorage (Burp keeps a value under its label in Java preferences; Caido stores it under
// the option's name).

function withServer(url: string): Options {
  return readOptions({ ...DEFAULT_OPTIONS, serverUrl: url });
}

function withAttempts(attempts: number): Options {
  return readOptions({
    serverUrl: "https://scan.hirdman.pro",
    autoFindings: true,
    includeOutOfScope: false,
    lowest: "LOW",
    watchTraffic: false,
    recheckNotChecked: true,
    attempts,
    alwaysRescan: false,
  });
}

const TRAFFIC = "Check new in-scope hosts seen in traffic";
const DIRECT_TLS = "Direct connection with certificate check";

/** The stored values are keyed by option name, so these labels can be reworded; they are the spec wording. */
const FROZEN_NAMES = [
  "Server URL",
  DIRECT_TLS,
  "Create findings automatically",
  "Include out-of-scope hosts",
  "Lowest severity to report",
  TRAFFIC,
  "Highlight hosts with leaks in HTTP History",
  "Re-check hosts that could not be checked",
  "Attempts when the server is unavailable",
  "Always rescan",
  "Find subdomains in responses",
];

/** The en and em dashes, which texts never use. */
const hasLongDash = (s: string): boolean =>
  s.includes("\u2013") || s.includes("\u2014");

const labels = (): string[] =>
  Object.values(SETTING_LABELS).map((s) => s.label);

describe("Options", () => {
  it("serverHostIsTheServerUrlHostOrNull", () => {
    expect(serverHost(DEFAULT_OPTIONS)).toBe("scan.hirdman.pro");
    expect(serverHost(withServer("https://Radar.example.com:8443/"))).toBe(
      "radar.example.com",
    );
    expect(serverHost(withServer("http://radar.example.com"))).toBeUndefined();
  });

  it("issueOptionsComeFromTheSettings", () => {
    const o = readOptions({
      serverUrl: "https://scan.hirdman.pro/",
      autoFindings: false,
      includeOutOfScope: true,
      lowest: "MEDIUM",
      watchTraffic: false,
      recheckNotChecked: true,
      attempts: 5,
      alwaysRescan: false,
    });
    expect(findingOptions(o, false)).toEqual({
      auto: false,
      includeOutOfScope: true,
      lowest: "MEDIUM",
      site: "https://scan.hirdman.pro",
    });
  });

  it("anUnusableServerUrlGivesIssuesNoLink", () => {
    expect(
      findingOptions(withServer("ftp://scan.hirdman.pro"), false).site,
    ).toBeUndefined();
  });

  it("aPrivateProjectGivesIssuesAndExportsNoLink", () => {
    // A link with ?domain= would send the target to the radar when clicked in a report.
    expect(
      findingOptions(withServer("https://scan.hirdman.pro"), true).site,
    ).toBeUndefined();
  });

  it("defaultsMatchSpec", () => {
    // Out-of-scope hosts get findings too: a check the user asked for should show up in Findings.
    expect(DEFAULT_OPTIONS).toEqual({
      serverUrl: "https://scan.hirdman.pro",
      directTls: false,
      autoFindings: true,
      includeOutOfScope: true,
      lowest: "LOW",
      watchTraffic: false,
      highlight: false,
      recheckNotChecked: true,
      attempts: 5,
      alwaysRescan: false,
      harvest: true,
    });
    expect(serverUrlProblem(DEFAULT_OPTIONS)).toBeUndefined();
  });

  it("badServerUrlIsReported", () => {
    expect(serverUrlProblem(withServer("http://scan.hirdman.pro"))).toBe(
      "Server URL must start with https://",
    );
    expect(serverUrlProblem(withServer(""))).toBe("Server URL is not valid");
    // Java's null: a value that is missing altogether.
    expect(
      serverUrlProblem({
        ...DEFAULT_OPTIONS,
        serverUrl: undefined as unknown as string,
      }),
    ).toBe("Server URL is not valid");
  });

  it("attemptsAreClamped", () => {
    expect(withAttempts(0).attempts).toBe(1);
    expect(withAttempts(-3).attempts).toBe(1);
    expect(withAttempts(50).attempts).toBe(10);
    expect(withAttempts(7).attempts).toBe(7);
  });

  it("missingLowestMeansLow", () => {
    expect(
      readOptions({
        serverUrl: "https://scan.hirdman.pro",
        autoFindings: true,
        includeOutOfScope: false,
        lowest: undefined,
        watchTraffic: false,
        recheckNotChecked: true,
        attempts: 5,
        alwaysRescan: false,
      }).lowest,
    ).toBe("LOW");
  });
});

describe("setting labels", () => {
  it("labelsAreTheSpecWording", () => {
    expect(labels()).toEqual([
      "Server URL",
      DIRECT_TLS,
      "Create findings automatically",
      "Include out-of-scope hosts",
      "Lowest severity to report",
      TRAFFIC,
      "Highlight hosts with leaks in HTTP History",
      "Re-check hosts that could not be checked",
      "Attempts when the server is unavailable",
      "Always rescan",
      "Find subdomains in responses",
    ]);
    expect(LOWEST_LEVELS.map(riskLabel)).toEqual(["High", "Medium", "Low"]);
  });

  it("namesAreFrozenAndEveryPanelSettingUsesThem", () => {
    expect(labels()).toEqual(FROZEN_NAMES);
    // Every option has its label, in the order of the options.
    expect(Object.keys(SETTING_LABELS)).toEqual(Object.keys(DEFAULT_OPTIONS));
    for (const l of labels()) {
      expect(l.length <= 80 && !hasLongDash(l), l).toBe(true);
    }
  });

  it("everySettingHasADescriptionInPlainWords", () => {
    for (const [name, { info }] of Object.entries(SETTING_LABELS)) {
      expect(info.length > 20 && info.length <= 400, name).toBe(true);
      expect(hasLongDash(info), name).toBe(false);
    }
    const traffic = SETTING_LABELS.watchTraffic.info;
    expect(traffic.includes("host names") && traffic.includes("24 hours")).toBe(
      true,
    );
    expect(SETTING_LABELS.highlight.info).toContain("nothing is sent");
    // Java checked that Verify TLS says "re-signs HTTPS"; its Caido replacement says the upstream proxy is skipped.
    expect(SETTING_LABELS.directTls.info).toContain(
      "Caido's upstream proxy is not used",
    );
    expect(SETTING_LABELS.autoFindings.info).toContain("once per host");
  });

  // From panelHasOneLineDescriptionAndSearchKeywords: Caido's settings have no search keywords.
  it("the settings description is one line that names Private project", () => {
    expect(SETTINGS_DESCRIPTION).not.toContain("\n");
    expect(SETTINGS_DESCRIPTION).toContain("Private project");
  });

  it("findingSubdomainsInResponsesIsOnUnlessTurnedOffAndNeedsNoProject", () => {
    // Like the login page check, which has no switch: on by default, and it only reads what Caido already has.
    expect(readOptions({ harvest: true }).harvest).toBe(true);
    expect(readOptions({ harvest: false }).harvest).toBe(false);
    expect(DEFAULT_OPTIONS.harvest).toBe(true);
  });

  it("burp texts carry over with the replacements, corrected where they would be false", () => {
    expect(SETTING_LABELS.serverUrl.info).toBe(
      "The server that checks hosts. Only domain and host names are sent, never to the target hosts. Requests go " +
        "through Caido's HTTP stack and its upstream proxy settings; the subdomain search, and every request when " +
        "Direct connection is on, goes to the Server URL directly. No account or API key is used.",
    );
    expect(SETTING_LABELS.directTls.info).toBe(
      "Off by default. Connect to the Server URL directly and check its TLS certificate. Caido's upstream proxy is not " +
        "used for these requests.",
    );
    expect(SETTING_LABELS.highlight.info).toBe(
      "Mark HTTP History items of hosts with leaks. Local only: the mark comes from results already in Caido and " +
        "nothing is sent.",
    );
    expect(SETTING_LABELS.harvest.info).toContain(
      "start of text responses Caido already has",
    );
    expect(SETTING_LABELS.autoFindings.info).toBe(
      "Create Caido findings for what the server reports for a checked host. Each finding name is created once per " +
        "host.",
    );
    expect(SETTING_LABELS.lowest.info).toBe(
      "Create Caido findings only for results of this severity or higher.",
    );
    for (const { info } of Object.values(SETTING_LABELS)) {
      expect(info).not.toContain("Sitemap");
      expect(info).not.toContain("findings for the findings");
    }
    expect(SETTINGS_DESCRIPTION).toBe(
      "Only host names you choose leave Caido, to the Server URL below; tick Private project on the Hirdman Radar " +
        "page to send nothing for a project.",
    );
  });
});

describe("reading options", () => {
  it("a value of the wrong type keeps the base value", () => {
    const base = { ...DEFAULT_OPTIONS, lowest: "MEDIUM" as const };
    expect(
      readOptions(
        {
          serverUrl: 5,
          directTls: "yes",
          lowest: "NONE",
          attempts: "7",
          unknown: true,
        },
        base,
      ),
    ).toEqual(base);
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    expect(readOptions("x")).toEqual(DEFAULT_OPTIONS);
    expect(readOptions({ attempts: Number.NaN }).attempts).toBe(5);
    expect(readOptions({ attempts: 2.7 }).attempts).toBe(2);
  });
});
