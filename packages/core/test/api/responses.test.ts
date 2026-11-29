import { expect, it } from "vitest";

import {
  arr,
  int,
  MalformedAnswer,
  MalformedEvent,
  obj,
  oneLine,
  optInt,
  optStr,
  parseJson,
  str,
} from "../../src/index";

// not ported: metaParses, metaHostsLeftIsReadWhenSent, jobPageParses, emptyJobPageHasNoEvents, subdomainsParse,
//   jobRequestJson: they test the Gson models (Meta, JobPage, SubdomainList, JobRequest), ported in Task 3 on top of
//   the readers below.

it("one line handles short text", () => {
  expect(oneLine("  plain ")).toBe("plain");
  expect(oneLine("a\u0000\u001b\u0085b")).toBe("a b");
  // Bidi overrides could make a server string read differently in Caido.
  expect(oneLine("evil‮txt.exe")).toBe("evil txt.exe");
});

it("the json readers take known fields strictly and ignore unknown ones", () => {
  const o = obj(
    parseJson('{"a":"x","n":3,"extra":[1],"nil":null,"list":["p",null,"q"]}'),
  );
  expect(str(o, "a")).toBe("x");
  expect(int(o, "n")).toBe(3);
  expect(optStr(o, "nil")).toBeUndefined();
  expect(optInt(o, "missing")).toBeUndefined();
  expect(arr(o, "list")).toEqual(["p", "q"]);
  expect(arr(o, "missing")).toEqual([]);
});

it("a wrong type in a known field is malformed", () => {
  const o = obj(parseJson('{"a":1,"n":1.5,"s":"3","list":{}}'));
  expect(() => str(o, "a")).toThrow(MalformedAnswer);
  expect(() => int(o, "n")).toThrow(MalformedAnswer);
  expect(() => int(o, "s")).toThrow(MalformedAnswer);
  expect(() => arr(o, "list")).toThrow(MalformedAnswer);
  expect(() => str(o, "gone")).toThrow("field gone is missing");
});

it("text that is not an object or not JSON is malformed", () => {
  expect(() => parseJson("<html>")).toThrow(MalformedAnswer);
  expect(() => obj(parseJson("[1]"))).toThrow(MalformedAnswer);
  expect(() => obj(parseJson("null"))).toThrow(MalformedAnswer);
});

it("a malformed event names the event and its number on one line", () => {
  expect(new MalformedEvent("queued", 4, "bad\nposition").message).toBe(
    "Malformed queued event #4: bad position",
  );
});
