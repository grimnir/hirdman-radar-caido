import { describe, expect, it } from "vitest";

import {
  cardFromJson,
  cardToJson,
  DOMAIN_HISTORY_EMPTY,
  domainCard,
  historyEntry,
  historyFromJson,
  historyToJson,
  historyWith,
  ResultStore,
  rowsToJson,
} from "../../src/index";
import { check } from "../support/store-samples";

// The card and the history in the header format, kept apart from the rows, for the backend's domains table.

const AT1 = Date.parse("2026-08-01T10:00:00Z");
const AT2 = Date.parse("2026-11-01T10:00:00Z");

function history() {
  return historyWith(
    historyWith(DOMAIN_HISTORY_EMPTY, historyEntry(AT1, 5, 2, 1, 4, 1, 2, 30)),
    historyEntry(AT2, 6, 3, 1, 9, 2, 2, 31),
  );
}

describe("card and history json", () => {
  it("a card is written as the header's card and reads back equal", () => {
    const card = domainCard({
      emails: 120,
      urls: 45,
      risk: "high",
      found: 612,
      checked: 400,
    });
    const json = cardToJson(card);
    expect(json).toBe(
      '{"emails":120,"urls":45,"risk":"high","found":612,"checked":400}',
    );
    const s = new ResultStore();
    s.apply("example.com", check("a.example.com", true, 0), AT1);
    const block = rowsToJson(
      s.domain("example.com"),
      new Map([["example.com", card]]),
      new Map(),
    );
    expect(block).toContain(`"card":${json}`);
    expect(cardFromJson(json)).toEqual(card);
  });

  it("a card with parts missing reads back with the same parts", () => {
    const card = domainCard({ risk: "low", checked: 3 });
    expect(cardFromJson(cardToJson(card))).toEqual(card);
  });

  it("a history is written as the header's history and reads back equal", () => {
    const h = history();
    const json = historyToJson(h);
    expect(json.startsWith('[{"at":"2026-08-01T10:00:00Z","hosts":5,')).toBe(
      true,
    );
    expect(historyFromJson(json)).toEqual(h);
    expect(historyFromJson(historyToJson(DOMAIN_HISTORY_EMPTY))).toEqual(
      DOMAIN_HISTORY_EMPTY,
    );
  });

  it("text that is no card or no history reads as none", () => {
    for (const bad of ["", "[]", "{", "1", '{"emails":1} x', "{}"]) {
      expect(cardFromJson(bad), bad).toBeUndefined();
    }
    for (const bad of ["", "{}", "[", '"x"', "[] x"]) {
      expect(historyFromJson(bad), bad).toBeUndefined();
    }
  });

  it("an entry that is no check is skipped, as in a header", () => {
    const json =
      '[1,{"at":"nope","hosts":1},{"at":"2026-08-01T10:00:00Z","hosts":1,"leaks":1,"high":0,' +
      '"stealer":7,"work":0,"personal":0,"db_records":0,"x":1}]';
    const h = historyFromJson(json);
    expect(h?.entries).toHaveLength(1);
    expect(h?.entries[0]?.stealer).toBe(7);
  });
});
