import { MalformedAnswer } from "./errors";

export type JsonObject = Record<string, unknown>;

/** Parses JSON text; anything that is not valid JSON is a malformed answer. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new MalformedAnswer(
      `not JSON: ${e instanceof Error ? e.message : "unreadable"}`,
    );
  }
}

function describe(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

/** The value as an object; arrays, null and scalars are malformed. */
export function obj(v: unknown, what = "answer"): JsonObject {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new MalformedAnswer(`${what} is ${describe(v)}, expected an object`);
  }
  return v as JsonObject;
}

function present(o: JsonObject, key: string): boolean {
  return o[key] !== undefined && o[key] !== null;
}

function wrong(key: string, expected: string, v: unknown): MalformedAnswer {
  return new MalformedAnswer(
    `field ${key} is ${describe(v)}, expected ${expected}`,
  );
}

export function optStr(o: JsonObject, key: string): string | undefined {
  if (!present(o, key)) return undefined;
  const v = o[key];
  if (typeof v !== "string") throw wrong(key, "a string", v);
  return v;
}

export function str(o: JsonObject, key: string): string {
  const v = optStr(o, key);
  if (v === undefined) throw new MalformedAnswer(`field ${key} is missing`);
  return v;
}

export function optInt(o: JsonObject, key: string): number | undefined {
  if (!present(o, key)) return undefined;
  const v = o[key];
  if (typeof v !== "number" || !Number.isInteger(v))
    throw wrong(key, "an integer", v);
  return v;
}

export function int(o: JsonObject, key: string): number {
  const v = optInt(o, key);
  if (v === undefined) throw new MalformedAnswer(`field ${key} is missing`);
  return v;
}

export function optNum(o: JsonObject, key: string): number | undefined {
  if (!present(o, key)) return undefined;
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v))
    throw wrong(key, "a number", v);
  return v;
}

export function optBool(o: JsonObject, key: string): boolean | undefined {
  if (!present(o, key)) return undefined;
  const v = o[key];
  if (typeof v !== "boolean") throw wrong(key, "a boolean", v);
  return v;
}

/** An array field; a missing or null field is an empty list, a non-array is malformed. */
export function arr(o: JsonObject, key: string): unknown[] {
  if (!present(o, key)) return [];
  const v = o[key];
  if (!Array.isArray(v)) throw wrong(key, "an array", v);
  return (v as unknown[]).filter((x) => x !== null);
}
