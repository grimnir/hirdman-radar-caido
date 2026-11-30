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

function render(markdown: string): string {
  return micromark(markdown, {
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
}

/** What is wrong with the rendered HTML, or undefined: only p, ul, li, a and br, and only kept links. */
function wrong(html: string, links: boolean): string | undefined {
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
];

it("rendered as GFM, no payload becomes a block, an image or a link of its own", () => {
  for (const p of PAYLOADS) {
    const html = render(describeAll(p));
    expect(wrong(html, true), `${p}\n${html}`).toBeUndefined();
    // Where links are not kept (detail alone) there is no link at all.
    const plain = render(findingDescription("LOW", p, NOTES));
    expect(wrong(plain, false), `${p}\n${plain}`).toBeUndefined();
    const field = render(escapeMarkdown(p));
    expect(wrong(field, false), `${p}\n${field}`).toBeUndefined();
    expect(wrong(render(htmlText(p)), false), p).toBeUndefined();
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
    const html = render(describeAll(input));
    expect(
      wrong(html, true),
      `${JSON.stringify(input)}\n${html}`,
    ).toBeUndefined();
    const plain = render(findingDescription("LOW", input, NOTES));
    expect(
      wrong(plain, false),
      `${JSON.stringify(input)}\n${plain}`,
    ).toBeUndefined();
    const field = render(escapeMarkdown(input));
    expect(
      wrong(field, false),
      `${JSON.stringify(input)}\n${field}`,
    ).toBeUndefined();
  }
});
