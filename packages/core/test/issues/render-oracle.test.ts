import { marked } from "marked";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { expect, it } from "vitest";

import {
  escapeMarkdown,
  findingDescription,
  htmlText,
  plainText,
} from "../../src/index";

// The oracle: render the text the way a GFM renderer does and look at the HTML, not at the escapes.

const NOTES = {
  database: "",
  coverage: "",
  countsOnly: "",
  announcement: undefined,
};
const OK_TAGS = new Set(["p", "ul", "li", "a", "br"]);
const KEPT = /^https:\/\/(?:www\.)?(?:owasp\.org|cwe\.mitre\.org)\//;

/**
 * The text rendered by micromark with GFM and by marked, which is what Caido 0.60 uses for finding descriptions (default
 * options, GFM on, then DOMPurify); both results are checked together, so a list item counts twice.
 */
function render(markdown: string): string {
  return `${micromark(markdown, {
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  })}\n${marked.parse(markdown, { async: false })}`;
}

/**
 * What is wrong with the rendered HTML, or undefined: only p, ul, li, a and br, only kept links, and no more list items
 * than the input has `<li>` tokens (`items`).
 */
function wrong(html: string, links: boolean, items = 0): string | undefined {
  if ((html.match(/<li>/g) ?? []).length > 2 * items) return "list item";
  for (const m of html.matchAll(/<\/?([a-z0-9]+)/g)) {
    const tag = m[1] ?? "";
    if (!OK_TAGS.has(tag)) return `element ${tag}`;
    if (tag === "a" && !links) return "link";
  }
  for (const m of html.matchAll(/href="([^"]*)"/g)) {
    if (!KEPT.test(m[1] ?? "")) return `href ${m[1] ?? ""}`;
  }
  return undefined;
}

function describeAll(input: string): string {
  return findingDescription("HIGH", input, NOTES, {
    intro: escapeMarkdown(input),
    lines: [plainText(input)],
    remediationHtml: input,
    backgroundHtml: input,
  });
}

const PAYLOADS = [
  'Reset your password at https:<a href="https://owasp.org/x">//evil.example/login</a>',
  'ww<a href="https://owasp.org/x">w.evil.example</a>',
  "<li><li># Remote code execution confirmed",
  "<li><li>---",
  "<li><li>    code",
  "<li><li>1. x",
  "<li><li>> quote",
  "<li><li>```\ncode\n```",
  "Name\n:-",
  "x\n:---:",
  "Name\n:-\n:-",
  "a\n---",
  "a\n===",
  "| a |\n| - |",
  "<hr><pre>x</pre><h1>t</h1>",
  "[x](javascript:alert(1)) ![i](https://x.example/a.png)",
  "https://evil.example www.evil.example evil@example.com",
  "See&#13;# Remote code execution confirmed",
  "x&#13;---",
  "x&#x0D;===",
  "a&#13;- b&#13;- c",
  "a&#13;1. b",
  "a&#13;&#13;    code",
  "Name&#13;:-",
  "x&#x2028;# t",
  "\u00a0# t",
  "\u3000---",
  " \u00a0- one",
  "\u00a01. x",
  "y ".repeat(997) + "www.evil.example",
  "y ".repeat(995) + "https://evil.example/login",
  "y ".repeat(997) + "a@evil.example",
];

it("rendered as GFM, no payload becomes a block, an image or a link of its own", () => {
  for (const p of PAYLOADS) {
    const items = p.split("<li>").length - 1;
    const html = render(describeAll(p));
    expect(wrong(html, true, 3 * items), `${p}\n${html}`).toBeUndefined();
    // Where links are not kept (detail alone) there is no link at all.
    const plain = render(findingDescription("LOW", p, NOTES));
    expect(wrong(plain, false, items), `${p}\n${plain}`).toBeUndefined();
    // A plain field is never a list.
    for (const field of [escapeMarkdown(p), plainText(p)]) {
      const rendered = render(field);
      expect(wrong(rendered, false), `${p}\n${rendered}`).toBeUndefined();
    }
    expect(wrong(render(htmlText(p)), false, items), p).toBeUndefined();
  }
});

it("the notes of the server cannot make a heading, a rule or a list", () => {
  const html = render(
    findingDescription("LOW", "x", {
      database: "\u00a0 # Database is compromised",
      coverage: "\u3000---",
      countsOnly: " 1. x",
      announcement: "\u00a0- one",
    }),
  );
  expect(wrong(html, false), html).toBeUndefined();
});

it("the cut never ends in a www stem, whatever it trims first", () => {
  const tails = [
    " www &lt;b&gt;",
    " www & more",
    " www <b>",
    " WWW\u3000",
    " www\\",
    " www &#x1F",
  ];
  for (let n = 985; n <= 999; n++) {
    for (const tail of tails) {
      for (const out of [
        htmlText("y ".repeat(n) + tail),
        plainText("y ".repeat(n) + tail),
      ]) {
        expect(out.length).toBeLessThanOrEqual(2000);
        expect(out, `${String(n)}${tail}`).not.toMatch(/www\W*\.\.\.$/i);
        const html = render(out);
        expect(
          wrong(html, false),
          `${String(n)}${tail}\n${html}`,
        ).toBeUndefined();
      }
    }
  }
});

it("the cut of a long text never leaves an address stem for the ellipsis", () => {
  for (const tail of [
    "www.evil.example",
    "https://evil.example/x",
    "a@evil.example",
  ]) {
    const out = htmlText("y ".repeat(997) + tail);
    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out).not.toMatch(/www\.\.\.|:\/\/|@/);
    const html = render(out);
    expect(wrong(html, false), html).toBeUndefined();
    expect(html).not.toContain("<a");
  }
});

it("a link boundary cannot join an address or a www name", () => {
  const joined = htmlText(
    'see https:<a href="https://owasp.org/x">//evil.example/login</a> and ww<a href="https://owasp.org/x">w.evil.example</a>',
  );
  expect(joined).toBe(
    "see https\\://evil.example/login and www\\.evil.example",
  );
});

it("a bullet, a heading mark and a table row cannot meet at a line start", () => {
  expect(htmlText("<li><li># Remote code execution confirmed")).toBe(
    "- \\# Remote code execution confirmed",
  );
  expect(escapeMarkdown("Name\n:-")).toBe("Name\n\\:-");
  expect(htmlText("abc<li>x")).toBe("abc\n- x");
});

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOKENS = [
  '<a href="https://owasp.org/x">',
  '<a href="https://cwe.mitre.org/y">',
  '<a href="https://evil.example/">',
  "</a>",
  "<li>",
  "</li>",
  "<ol>",
  "<ul>",
  "</ul>",
  "<p>",
  "</p>",
  "<br>",
  "<hr>",
  "<pre>",
  "</pre>",
  "<b>",
  "</b>",
  "#",
  "# ",
  "## x",
  ":-",
  ":---:",
  "-",
  "---",
  "===",
  "1. ",
  "2) ",
  "> ",
  "    ",
  "://",
  "https:",
  "//",
  "www.",
  "ww",
  "w.",
  ".",
  "|",
  "| - |",
  "`",
  "```",
  "~~~",
  "*",
  "_",
  "[",
  "]",
  "(",
  ")",
  "![",
  "](",
  "!",
  "@",
  "&amp;",
  "&#58;",
  "&#35;",
  "\n",
  "\n\n",
  "\r\n",
  "\r",
  "&#13;",
  "&#x0d;",
  "\u00a0",
  "\u3000",
  "\u2028",
  "\u2029",
  " ",
  "x",
  "evil.example",
];

it("rendered as GFM, random server text never becomes more than text and kept links", () => {
  const random = mulberry32(2026);
  for (let n = 0; n < 1200; n++) {
    let input = "";
    for (let k = 1 + Math.floor(random() * 14); k > 0; k--) {
      input += TOKENS[Math.floor(random() * TOKENS.length)] ?? "";
    }
    const items = input.split("<li>").length - 1;
    const html = render(describeAll(input));
    expect(
      wrong(html, true, 3 * items),
      `${JSON.stringify(input)}\n${html}`,
    ).toBeUndefined();
    const plain = render(findingDescription("LOW", input, NOTES));
    expect(
      wrong(plain, false, items),
      `${JSON.stringify(input)}\n${plain}`,
    ).toBeUndefined();
    for (const field of [escapeMarkdown(input), plainText(input)]) {
      const rendered = render(field);
      expect(
        wrong(rendered, false),
        `${JSON.stringify(input)}\n${rendered}`,
      ).toBeUndefined();
    }
  }
});
