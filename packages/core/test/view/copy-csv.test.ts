import { describe, expect, it } from "vitest";

import { copyCsv, ResultStore } from "../../src/index";
import {
  checked,
  D,
  hostsOf,
  leak,
  notChecked,
  shown,
  views,
} from "../support/view-samples";

const FORTI = {
  kind: "KNOWN_PATH",
  label: "FortiGate SSL VPN",
  path: "/remote/login",
} as const;
const HEADER =
  "Host,Risk,Scope,Type,Infostealer,Work,Host logins,DB records,Change,Latest breach,Login page,Status";

describe("copied CSV", () => {
  it("rowsGiveHostsCsvAndNotChecked", () => {
    const store = new ResultStore();
    checked(store, "vpn.example.com", 12, 3, 40, 5, 2, [leak("high")]);
    notChecked(store, "old.example.com");
    notChecked(store, "old2.example.com");
    const marks = (h: string): { inScope: boolean } => ({
      inScope: !h.startsWith("old2"),
    });
    const rows = shown(store, "ALL", "", { marks, scopeSet: true });
    expect(hostsOf(rows)[0]).toBe("vpn.example.com");
    expect(copyCsv([rows[0]!, rows[2]!])).toBe(
      `${HEADER}\n` +
        "vpn.example.com,High,in,,12,3,40,7,new,,,Checked (leaks found)\n" +
        "old2.example.com,,out,,,,,,,,,Check failed\n",
    );
    store.noteLogin("vpn.example.com", FORTI);
    const again = shown(store, "ALL", "", { marks, scopeSet: true });
    expect(again[0]!.cells["Login page"]).toBe("FortiGate SSL VPN");
    expect(again[1]!.cells["Login page"]).toBe("");
    expect(again[0]!.cells.Risk).toBe("High");
    expect(again[0]!.cells.Infostealer).toBe("12");
  });

  it("csvQuotesCellsAndDefusesFormulas", () => {
    const store = new ResultStore();
    checked(store, "a.example.com", 0, 0, 0, 0, 0);
    store.noteLogin("a.example.com", {
      kind: "KNOWN_PATH",
      label: '=HYPERLINK("x"),y',
      path: "/login",
    });
    const lines = copyCsv(
      views(store.domain(D), () => ({ inScope: true })),
    ).split("\n");
    expect(lines[1]).toBe(
      'a.example.com,,in,,0,0,0,0,,,"\'=HYPERLINK(""x""),y",Checked (nothing found)',
    );
  });

  it("theCopiedCsvHasTheOriginalColumnsOnly", () => {
    const store = new ResultStore();
    checked(store, "a.example.com", 1, 0, 0, 0, 0, [leak("high")]);
    const csv = copyCsv(
      views(store.domain(D), () => ({ inScope: true, findings: 2 })),
    );
    expect(csv.startsWith(`${HEADER}\n`), csv).toBe(true);
    expect(csv).not.toContain("Findings");
    expect(csv).not.toContain("Triage");
  });
});
