import type { Finding } from "../api/events";

/** Ordered lowest first, so the index ranks risk. */
export const RISKS = ["NONE", "LOW", "MEDIUM", "HIGH"] as const;

export type Risk = (typeof RISKS)[number];

const LABELS: Record<Risk, string> = {
  NONE: "",
  LOW: "Low",
  MEDIUM: "Medium",
  HIGH: "High",
};

export function riskLabel(r: Risk): string {
  return LABELS[r];
}

/** The name in the JSON export; it stays when the label is reworded. */
export function riskCode(r: Risk): string {
  return r.toLowerCase();
}

/** Negative when `a` ranks below `b`, like Java's compareTo. */
export function compareRisk(a: Risk, b: Risk): number {
  return RISKS.indexOf(a) - RISKS.indexOf(b);
}

/** The highest severity among the findings; unknown severities count as none. */
export function riskOf(findings: readonly Finding[]): Risk {
  let top: Risk = "NONE";
  for (const f of findings) {
    const r = riskOfSeverity(f.severity);
    if (compareRisk(r, top) > 0) top = r;
  }
  return top;
}

export function riskOfSeverity(severity: string | undefined): Risk {
  switch ((severity ?? "").toLowerCase()) {
    case "high":
      return "HIGH";
    case "medium":
      return "MEDIUM";
    case "low":
      return "LOW";
    default:
      return "NONE";
  }
}
