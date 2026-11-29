import { expect, it } from "vitest";

import {
  type BreachSource,
  breachSource,
  hostResult,
  sourcesLine,
  type Top,
  topSources,
} from "../../src/index";

function row(host: string, ...sources: BreachSource[]) {
  return hostResult({
    host,
    domain: "example.com",
    status: "CHECKED",
    stealer: 1,
    checkedAt: Date.parse("2026-11-01T10:00:00Z"),
    sources,
  });
}

it("sourcesAreGroupedByNameAndDate", () => {
  const top = topSources(
    [
      row(
        "a.example.com",
        breachSource("Stealer Logs", "2024-03", 12),
        breachSource("Forum Dump", "2019", 1),
      ),
      row("b.example.com", breachSource("Stealer Logs", "2024-03", 5)),
      row("c.example.com", breachSource("Stealer Logs", "2022", 2)),
    ],
    10,
  );
  expect(top).toEqual([
    { name: "Stealer Logs", date: "2024-03", hosts: 2, records: 17 },
    { name: "Stealer Logs", date: "2022", hosts: 1, records: 2 },
    { name: "Forum Dump", date: "2019", hosts: 1, records: 1 },
  ]);
});

it("theMostHostsComeFirstThenTheMostRecords", () => {
  const top = topSources(
    [
      row(
        "a.example.com",
        breachSource("A", undefined, 100),
        breachSource("B", undefined, 1),
      ),
      row("b.example.com", breachSource("B", undefined, 1)),
      row("c.example.com", breachSource("C", undefined, 50)),
    ],
    10,
  );
  expect(top.map((t) => t.name)).toEqual(["B", "A", "C"]);
});

it("onlyTheTopTenAreKept", () => {
  const many: BreachSource[] = [];
  for (let i = 0; i < 10; i++)
    many.push(breachSource(`S${i}`, undefined, i + 1));
  const rows = [];
  for (let h = 0; h < 3; h++) {
    rows.push(row(`h${h}.example.com`, ...many));
    rows.push(
      row(`g${h}.example.com`, breachSource(`Extra${h}`, undefined, 1)),
    );
  }
  expect(topSources(rows)).toHaveLength(10);
});

it("rowsWithoutSourcesGiveNothing", () => {
  expect(topSources([row("a.example.com")], 10)).toEqual([]);
});

it("theLineNamesTheSourcesWithDatesAndTheCaveat", () => {
  const top: Top[] = [
    { name: "Stealer Logs", date: "2024-03", hosts: 2, records: 17 },
    { name: "Forum Dump", date: undefined, hosts: 1, records: 1 },
  ];
  const line = sourcesLine(top);
  expect(
    line.startsWith(
      "Top sources: Stealer Logs (2024-03): 2 hosts, 17 records; Forum Dump: 1 host, 1 record.",
    ),
    line,
  ).toBe(true);
  expect(line).toContain("One record may count for several hosts");
  expect(sourcesLine([])).toBe("");
});

it("the line passes each name and date through the text function", () => {
  const top: Top[] = [{ name: "a", date: "2024", hosts: 1, records: 2 }];
  expect(sourcesLine(top, (s) => s.toUpperCase())).toContain(
    "A (2024): 1 host",
  );
});
