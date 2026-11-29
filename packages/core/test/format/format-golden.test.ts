import { describe, expect, it } from "vitest";

import {
  breachSource,
  type Finding,
  type HostResult,
  hostResult,
  finding as makeFinding,
  previous,
  PREVIOUS_FIRST,
} from "../../src/index";
import {
  CARD,
  DOMAIN,
  HISTORY,
  sampleProject,
  sampleRows,
  sampleRowsOf02,
  sorted,
} from "../support/format-sample";
import { readGolden } from "../support/goldens";
import { load } from "../support/project-load";

// The golden files pin the exact bytes of the project block, so a renamed field shows as a diff of a file in review.
// The files are copied from Burp 0.3 and never regenerated here.

const WRITTEN_CHECKED = Date.parse("2026-11-18T09:30:00Z");
const WRITTEN_EARLIER = Date.parse("2026-11-10T08:00:00Z");

function written(
  kind: string,
  name: string,
  severity: string,
  detail: string,
): Finding {
  return makeFinding({
    kind,
    severity,
    confidence: "firm",
    name,
    detail,
    background: "<p>Infostealer logs hold sign-ins of this host.</p>",
    remediation: "<p>Reset the passwords and end the sessions.</p>",
  });
}

/**
 * The rows of the check that v0.1.0 and v0.2.0 saved and exported in the *-0.1.0.json and *-0.2.0.json files: written by
 * those builds from one synthetic check, not by hand. `of020` adds what 0.2.0 kept: an earlier check of three hosts and a
 * saved result of the server for vpn.
 */
function writtenRows(of020: boolean): HostResult[] {
  return [
    hostResult({
      host: "vpn.example.com",
      domain: DOMAIN,
      status: "CHECKED",
      stealer: 12,
      work: 3,
      personal: 1,
      dbRecords: 40,
      findings: [
        written(
          "stealer",
          "Infostealer records linked to host",
          "high",
          "<p>Found <b>12</b> records.</p>",
        ),
        written(
          "work",
          "Work accounts found in breaches",
          "high",
          "<p>Found <b>3</b> accounts.</p>",
        ),
      ],
      checkedAt: WRITTEN_CHECKED,
      sources: [
        breachSource("Stealer Logs", "2024-03", 12),
        breachSource("Collection One", undefined, 3),
        breachSource("Forum Dump", "2019", 1),
      ],
      login: {
        kind: "KNOWN_PATH",
        label: "FortiGate SSL VPN",
        path: "/remote/login",
      },
      replayed: of020,
      previous: of020 ? previous(10, 3, 2, 35, WRITTEN_EARLIER) : undefined,
    }),
    hostResult({
      host: "www.example.com",
      domain: DOMAIN,
      status: "CLEAN",
      checkedAt: WRITTEN_CHECKED,
      login: { kind: "PASSWORD_FORM", label: "Password form", path: "/login" },
      previous: of020 ? previous(0, 0, 0, 0, WRITTEN_EARLIER) : undefined,
    }),
    hostResult({
      host: "mail.example.com",
      domain: DOMAIN,
      status: "CHECKED",
      personal: 4,
      dbRecords: 9,
      findings: [
        written(
          "host",
          "Credentials for host found in breaches",
          "medium",
          "<p>Found <b>4</b> logins.</p>",
        ),
      ],
      checkedAt: WRITTEN_CHECKED,
      sources: [breachSource("Stealer Logs", "2023-11-02", 4)],
      previous: of020 ? PREVIOUS_FIRST : undefined,
    }),
    hostResult({
      host: "old.example.com",
      domain: DOMAIN,
      status: "NOT_CHECKED",
      checkedAt: WRITTEN_CHECKED,
      previous: of020 ? previous(1, 0, 0, 2, WRITTEN_EARLIER) : undefined,
    }),
    hostResult({
      host: "new.example.com",
      domain: DOMAIN,
      status: "FOUND",
    }),
  ];
}

describe("format golden files", () => {
  it("projectBlockIsWrittenAsTheGolden", () => {
    expect(sampleProject()).toBe(readGolden("project-0.3.json"));
  });

  it("projectBlockGoldenReadsIntoTheSampleRows", () => {
    const { store, errors } = load(readGolden("project-0.3.json"));
    expect(errors).toEqual([]);
    expect(sorted(store.all())).toEqual(sorted(sampleRows()));
    expect(store.card(DOMAIN)).toEqual(CARD);
    expect(store.history(DOMAIN)).toEqual(HISTORY);
  });

  it("projectBlockOf02IsMovedIntoTheSampleRows", () => {
    // project-0.2.json was derived by hand to the 0.2.0 ResultsJson shape (format 2, no header), not produced by a 0.2.0 run.
    const old = readGolden("project-0.2.json");
    expect(old.startsWith('{"v":2,'), old).toBe(true);
    const { store, errors } = load(old);
    expect(errors).toEqual([]);
    expect(sorted(store.all())).toEqual(sorted(sampleRowsOf02()));
    expect(store.card(DOMAIN), "0.2 saved no card").toBeUndefined();
    expect(store.history(DOMAIN).entries, "0.2 saved no history").toEqual([]);
    // not ported: the move of the Burp project keys (hirdman.radar.domain.* to hirdman.radar.v3.domain.*), ProjectStore
    // plumbing that Task 16 replaces with the SQLite row codec.
  });

  it("projectBlockWrittenBy010LoadsWithEveryRow", () => {
    const saved = readGolden("project-0.1.0.json");
    expect(saved.startsWith('{"v":2,'), saved).toBe(true);
    const { store, errors } = load(saved);
    expect(errors).toEqual([]);
    expect(sorted(store.all())).toEqual(sorted(writtenRows(false)));
  });

  it("projectBlockWrittenBy020LoadsWithEveryRow", () => {
    const { store, errors } = load(readGolden("project-0.2.0.json"));
    expect(errors).toEqual([]);
    expect(sorted(store.all())).toEqual(sorted(writtenRows(true)));
  });

  // not ported: export format, Task 12: jsonExportWrittenBy010ImportsWithEveryRow, jsonExportWrittenBy020ImportsWithEveryRow,
  // jsonExportIsWrittenAsTheGolden, jsonExportGoldenImportsIntoTheSampleRows, csvExportIsWrittenAsTheGolden and
  // csvGoldenKeepsTheHeaderOf020 (the export-* files are copied for it).

  it("goldensHoldOnlyExampleHosts", () => {
    const named = /"(?:host|domain)"\s*:\s*"([^"]*)"/g;
    for (const name of [
      "project-0.3.json",
      "project-0.2.json",
      "export-0.3.json",
      "export-0.3.csv",
      "project-0.1.0.json",
      "export-0.1.0.json",
      "project-0.2.0.json",
      "export-0.2.0.json",
    ]) {
      const text = readGolden(name);
      const names: string[] = [];
      if (name.endsWith(".csv")) {
        for (const line of text.split("\n").slice(1)) {
          if (line === "") continue;
          const c = line.split(",", 3);
          names.push(c[0]!, c[1]!);
        }
      } else {
        for (const m of text.matchAll(named)) names.push(m[1]!);
      }
      expect(names.length, name).toBeGreaterThan(0);
      for (const n of names) {
        expect(
          n === "example.com" || n.endsWith(".example.com"),
          `${name}: ${n}`,
        ).toBe(true);
      }
      expect(text.includes("@"), name).toBe(false);
      expect(/https?:\/\/(?!scan\.example\.com)/s.test(text), name).toBe(false);
    }
  });
});
