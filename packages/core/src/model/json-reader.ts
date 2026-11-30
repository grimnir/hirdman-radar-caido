// A small pull reader for the lenient JSON the plugin wrote itself, shared by the project block and the import of
// exports (which checks strictness first, then reads with this).

/** The longest string a saved row may hold; finding texts are cut well below it. */
export const MAX_STRING = 20_000;
/** The deepest nesting the reader follows, so a forged row cannot exhaust the stack. */
const MAX_DEPTH = 255;

/** A number as written, so "1E0" is no plain index. */
export class JsonNumber {
  constructor(readonly text: string) {}
}

/** A JSON value; `undefined` is the JSON null. */
export type Json =
  undefined | boolean | string | JsonNumber | Json[] | Map<string, Json>;

/** The block, or one of its rows, cannot be read. */
export class Unreadable extends Error {}

type Kind = "object" | "array" | "string" | "number" | "boolean" | "null";

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const LITERAL_END = /[\s/\\;#=,{}[\]:]/;

/**
 * Lenient on purpose: the plugin wrote this data itself, and a soft reader keeps older data loading. Comments, single
 * quotes, unquoted names and values and ";" between members are read; the import of foreign files is strict.
 */
export class Reader {
  private pos = 0;
  private depth = 0;

  constructor(private readonly s: string) {}

  private fail(why: string): never {
    throw new Unreadable(`${why} at ${this.pos}`);
  }

  private ws(): void {
    const s = this.s;
    for (;;) {
      const c = s.charAt(this.pos);
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
        this.pos++;
      } else if (c === "#") {
        this.lineEnd();
      } else if (c === "/" && s.charAt(this.pos + 1) === "/") {
        this.lineEnd();
      } else if (c === "/" && s.charAt(this.pos + 1) === "*") {
        const end = s.indexOf("*/", this.pos + 2);
        if (end < 0) this.fail("unterminated comment");
        this.pos = end + 2;
      } else {
        return;
      }
    }
  }

  private lineEnd(): void {
    const end = this.s.indexOf("\n", this.pos);
    this.pos = end < 0 ? this.s.length : end + 1;
  }

  /** The end of the text, comments and white space left out. */
  atEnd(): boolean {
    this.ws();
    return this.pos >= this.s.length;
  }

  private literalEnd(): number {
    let i = this.pos;
    while (i < this.s.length && !LITERAL_END.test(this.s.charAt(i))) i++;
    return i;
  }

  /** What kind of value comes next; the value is not consumed. */
  peek(): Kind {
    this.ws();
    const c = this.s.charAt(this.pos);
    if (c === "{") return "object";
    if (c === "[") return "array";
    if (c === '"' || c === "'") return "string";
    const text = this.s.slice(this.pos, this.literalEnd());
    if (text === "") this.fail("a value is missing");
    if (NUMBER.test(text)) return "number";
    const lower = text.toLowerCase();
    if (lower === "true" || lower === "false") return "boolean";
    if (lower === "null") return "null";
    return "string";
  }

  private push(): void {
    if (this.depth >= MAX_DEPTH) this.fail("nested too deeply");
    this.depth++;
  }

  private expect(c: string): void {
    this.ws();
    if (this.s.charAt(this.pos) !== c) this.fail(`expected ${c}`);
    this.pos++;
  }

  private quoted(quote: string): string {
    const s = this.s;
    this.pos++;
    let out = "";
    for (;;) {
      let i = this.pos;
      while (i < s.length && s.charAt(i) !== quote && s.charAt(i) !== "\\") {
        i++;
      }
      if (i >= s.length) this.fail("unterminated string");
      out += s.slice(this.pos, i);
      this.pos = i + 1;
      if (s.charAt(i) === quote) return out;
      out += this.escape();
    }
  }

  private escape(): string {
    const c = this.s.charAt(this.pos++);
    switch (c) {
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "u": {
        const hex = this.s.slice(this.pos, this.pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("bad \\u escape");
        this.pos += 4;
        return String.fromCharCode(parseInt(hex, 16));
      }
      case '"':
      case "'":
      case "\\":
      case "/":
        return c;
      case "\n":
        return "\n";
      default:
        return this.fail("bad escape");
    }
  }

  /** A string value, quoted or not; a number or a keyword gives its text. */
  string(): string {
    const kind = this.peek();
    const c = this.s.charAt(this.pos);
    if (kind === "string" && (c === '"' || c === "'")) return this.quoted(c);
    if (kind === "object" || kind === "array") this.fail("expected a string");
    const end = this.literalEnd();
    const text = this.s.slice(this.pos, end);
    this.pos = end;
    return text;
  }

  /** The text of the number that comes next. */
  numberText(): string {
    if (this.peek() !== "number") this.fail("expected a number");
    return this.string();
  }

  private name(): string {
    this.ws();
    const c = this.s.charAt(this.pos);
    if (c === '"' || c === "'") return this.quoted(c);
    const end = this.literalEnd();
    const text = this.s.slice(this.pos, end);
    if (text === "") this.fail("a name is missing");
    this.pos = end;
    return text;
  }

  /** Reads an object; `member` gets each name and must read the value that follows it. */
  object(member: (name: string) => void): void {
    this.expect("{");
    this.push();
    this.ws();
    if (this.s.charAt(this.pos) === "}") {
      this.pos++;
      this.depth--;
      return;
    }
    for (;;) {
      const name = this.name();
      this.ws();
      const c = this.s.charAt(this.pos);
      if (c !== ":" && c !== "=") this.fail("expected :");
      this.pos++;
      if (c === "=" && this.s.charAt(this.pos) === ">") this.pos++;
      member(name);
      this.ws();
      const next = this.s.charAt(this.pos++);
      if (next === "}") break;
      if (next !== "," && next !== ";") this.fail("unterminated object");
    }
    this.depth--;
  }

  /** Reads an array; `item` must read one value each time. */
  array(item: () => void): void {
    this.expect("[");
    this.push();
    this.ws();
    if (this.s.charAt(this.pos) === "]") {
      this.pos++;
      this.depth--;
      return;
    }
    for (;;) {
      item();
      this.ws();
      const next = this.s.charAt(this.pos++);
      if (next === "]") break;
      if (next !== "," && next !== ";") this.fail("unterminated array");
    }
    this.depth--;
  }

  skip(): void {
    this.value({ long: false });
  }

  /**
   * One value as a small tree. A string or name longer than MAX_STRING sets `flag.long`; the row is then dropped. The
   * nesting limit bounds the depth.
   */
  value(flag: { long: boolean }): Json {
    switch (this.peek()) {
      case "object": {
        const o = new Map<string, Json>();
        this.object((name) => {
          if (name.length > MAX_STRING) flag.long = true;
          o.set(name, this.value(flag));
        });
        return o;
      }
      case "array": {
        const a: Json[] = [];
        this.array(() => a.push(this.value(flag)));
        return a;
      }
      case "string": {
        const s = this.string();
        if (s.length > MAX_STRING) flag.long = true;
        return s;
      }
      case "number":
        return new JsonNumber(this.string());
      case "boolean":
        return this.string().toLowerCase() === "true";
      case "null":
        this.string();
        return undefined;
    }
  }
}
