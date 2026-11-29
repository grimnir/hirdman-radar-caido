import { expect, it } from "vitest";

import {
  compareRisk,
  finding,
  hostStatusCode,
  hostStatusLabel,
  riskCode,
  riskLabel,
  riskOf,
  riskOfSeverity,
  RISKS,
} from "../../src/index";

// not ported: colours, Task 13 (RiskColorsTest: riskColorsMeetContrastOnEveryRow, colorsAreTheSpecOnes,
// contrastIsTheWcagRatio, darkMeansADimBackground, readableFallsBackWhenFaint, aWashKeepsTextReadableOnBothThemes)

it("risks are ordered lowest first", () => {
  expect(RISKS).toEqual(["NONE", "LOW", "MEDIUM", "HIGH"]);
  expect(compareRisk("HIGH", "MEDIUM")).toBeGreaterThan(0);
  expect(compareRisk("NONE", "LOW")).toBeLessThan(0);
  expect(compareRisk("LOW", "LOW")).toBe(0);
});

it("a severity is parsed ignoring case and unknown ones count as none", () => {
  expect(riskOfSeverity("High")).toBe("HIGH");
  expect(riskOfSeverity("MEDIUM")).toBe("MEDIUM");
  expect(riskOfSeverity("low")).toBe("LOW");
  expect(riskOfSeverity("info")).toBe("NONE");
  expect(riskOfSeverity(undefined)).toBe("NONE");
});

it("the risk of findings is the highest severity", () => {
  expect(riskOf([])).toBe("NONE");
  expect(
    riskOf([finding({ severity: "low" }), finding({ severity: "high" })]),
  ).toBe("HIGH");
  expect(riskOf([finding({ severity: "weird" })])).toBe("NONE");
});

it("labels and codes", () => {
  expect(riskLabel("HIGH")).toBe("High");
  expect(riskLabel("NONE")).toBe("");
  expect(riskCode("MEDIUM")).toBe("medium");
  expect(hostStatusCode("CHECKED")).toBe("leaks");
  expect(hostStatusCode("NOT_CHECKED")).toBe("failed");
  expect(hostStatusLabel("FOUND")).toBe("Not checked yet");
  expect(hostStatusLabel("CLEAN")).toBe("Checked (nothing found)");
});
