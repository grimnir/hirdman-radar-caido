import { describe, expect, it } from "vitest";

import { escapeMarkdown, htmlText } from "../../src/index";
import { problem } from "../support/safe-text";

// Ported from IssueHtmlTest. Burp got balanced HTML; here the server HTML becomes escaped Markdown text. Expected values
// that held a tag or an entity are translated to the text form (marked "translated"). The HTML-balance checker of the
// Java test is replaced by the Markdown safety checker in test/support/safe-text.ts.

const LINKS = { links: true } as const;

it("deepNestingIsCutToText", () => {
  // Java: 2400 nested lists overflowed Swing. Here tags deeper than 6 are text too, and the text is capped.
  const deep = `${"<ul>".repeat(2400)}x${"</ul>".repeat(2400)}`;
  const out = htmlText(deep);
  expect(out.length).toBeLessThanOrEqual(2000);
  expect(out.length).toBeGreaterThan(1990);
  expect(out.startsWith("&lt;ul&gt;".repeat(100))).toBe(true);
  expect(out.endsWith("...")).toBe(true);
  // translated: the first 6 tags are consumed, the 2 beyond them stay as text
  expect(htmlText(`${"<ul>".repeat(8)}x${"</ul>".repeat(8)}`)).toBe(
    "&lt;ul&gt;&lt;ul&gt;x&lt;/ul&gt;&lt;/ul&gt;",
  );
  // translated: formatting tags give plain text
  expect(htmlText("<p><b><i>x</i></b></p>")).toBe("x");
  expect(
    htmlText(
      '<ul><li><b>a</b><br><i>b</i></li><li><a href="https://cwe.mitre.org/">c</a></li></ul>',
    ),
  ).toBe("- a\nb\n- c");
  expect(
    htmlText(
      '<ul><li><b>a</b><br><i>b</i></li><li><a href="https://cwe.mitre.org/">c</a></li></ul>',
      LINKS,
    ),
  ).toBe("- a\nb\n- [c](https://cwe.mitre.org/)");
});

it("onlyPlainNamedEntitiesStay", () => {
  // translated: entities are decoded to text, then the text is escaped; "&nbsp;" is a plain space
  expect(htmlText("&amp; &lt; &gt; &quot; &nbsp; &#39;")).toBe(
    "&amp; &lt; &gt; \"   '",
  );
  expect(htmlText("&copy; &AMP; &lt")).toBe("&amp;copy; &amp;AMP; &amp;lt");
});

it("numericEntitiesGetTheRawCharacterRules", () => {
  // Bidi and control characters are dropped whether they come raw or as an entity.
  expect(htmlText("&#x202E;x&#0;&#8203;y&#X202e;")).toBe("xy");
  // translated: the decoded characters are escaped as text
  expect(htmlText("&#60;script&#x3E;&#34;&#39;&#38;")).toBe(
    "&lt;script&gt;\"'&amp;",
  );
  // translated: the trailing line break is stripped
  expect(htmlText("&#8226; &#x1F600;&#10;")).toBe("• \u{1F600}");
  expect(htmlText("&#1114112;&#xD800;&#xDFFF;")).toBe("");
});

it("supplementaryFormatCharactersAndLoneSurrogatesAreDropped", () => {
  expect(htmlText("a\uDB40\uDC01b\uD800😀\uDC00")).toBe("ab\u{1F600}");
});

it("linksGoOnlyToKnownReferenceSitesAndTheServer", () => {
  for (const host of [
    "cwe.mitre.org",
    "capec.mitre.org",
    "attack.mitre.org",
    "owasp.org",
    "www.owasp.org",
    "cheatsheetseries.owasp.org",
    "hirdman.pro",
    "www.hirdman.pro",
    "www.cisa.gov",
    "pages.nist.gov",
    "CWE.MITRE.ORG",
  ]) {
    // translated: an allowed link becomes a Markdown link
    expect(htmlText(`<a href="https://${host}/x">l</a>`, LINKS), host).toBe(
      `[l](https://${host}/x)`,
    );
  }
  for (const host of [
    "evil.example",
    "1.2.3.4",
    "cwe.mitre.org.evil.example",
    "evil-owasp.org",
    "mitre.org",
    "x.hirdman.pro",
    "radar.example.com",
  ]) {
    expect(htmlText(`<a href="https://${host}/">l</a>`, LINKS), host).toBe(
      `&lt;a href="https\\://${host}/"&gt;l&lt;/a&gt;`,
    );
  }
  expect(
    htmlText('<a href="https://Radar.example.com/x">l</a>', {
      links: true,
      serverHost: "radar.example.com",
    }),
  ).toBe("[l](https://Radar.example.com/x)");
});

const ALPHABET =
  "<>/\"'&;#abcdefghijklmnopqrstuvwxyz0123456789 \n\u0000\u202E\u2066[]()!`*_-~|@:.";
const TOKENS = [
  "<p>",
  "</p>",
  "<b>",
  "</b>",
  "<i>",
  "</i>",
  "<ul>",
  "</ul>",
  "<ol>",
  "</ol>",
  "<li>",
  "</li>",
  "<br>",
  '<a href="https://owasp.org/x">',
  '<a href="https://evil.example/">',
  "</a>",
  "<script>",
  "<B>",
  "&amp;",
  "&nbsp;",
  "&copy;",
  "&#x202E;",
  "&#0;",
  "&#60;",
  "&#x3c;",
  "&#1114112;",
  "&#xD800;",
  "\u{1F600}",
  "\uDB40\uDC01",
  "![",
  "](",
  "](https://x)",
  "https://x.example",
  "www.x",
  "\n1. ",
  "\n# ",
  "\n- ",
  "```",
  "\r\n",
];

/** A small seeded generator, so a failure repeats. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

it("randomInputComesOutAsSafeMarkdownText", () => {
  const random = mulberry32(75);
  const below = (n: number): number => Math.floor(random() * n);
  for (let n = 0; n < 5000; n++) {
    let input = "";
    const len = below(300);
    while (input.length < len) {
      input +=
        below(10) < 3
          ? (TOKENS[below(TOKENS.length)] ?? "")
          : (ALPHABET[below(ALPHABET.length)] ?? "");
    }
    for (const links of [false, true]) {
      const out = htmlText(input, { links });
      expect(problem(out), `input: ${JSON.stringify(input)}`).toBeUndefined();
      expect(out.length).toBeLessThanOrEqual(2000);
    }
  }
});

it("theCheckerCatchesBadOutput", () => {
  for (const bad of [
    "<b>",
    "a>b",
    "![a](https://x)",
    "[a](javascript:alert(1))",
    "[a](http://x.example/)",
    "&copy;",
    "&#x202E;",
    "a\u202Eb",
    "a\u0000",
    "a`b",
    "a\uD800b",
  ]) {
    expect(problem(bad), bad).toBeDefined();
  }
  expect(
    problem("a &amp; [b](https://owasp.org/x)\n- c \\`d\\` \\[e\\]\\(f)"),
  ).toBeUndefined();
});

describe("escapeMarkdown", () => {
  it("escapesTheCharactersThatMakeMarkup", () => {
    expect(escapeMarkdown("<b>x</b> & `c` *d* _e_ ~f~ |g|")).toBe(
      "&lt;b&gt;x&lt;/b&gt; &amp; \\`c\\` \\*d\\* \\_e\\_ \\~f\\~ \\|g\\|",
    );
    expect(escapeMarkdown("![a](https://x) [t](javascript:alert(1))")).toBe(
      "!\\[a\\]\\(https\\://x) \\[t\\]\\(javascript:alert(1))",
    );
    expect(escapeMarkdown("back\\slash")).toBe("back\\\\slash");
  });

  it("escapesWhatStartsALine", () => {
    expect(
      escapeMarkdown("# h\n- a\n+ b\n1. c\n2) d\n===\n    code\n> q"),
    ).toBe("\\# h\n\\- a\n\\+ b\n1\\. c\n2\\) d\n\\===\ncode\n&gt; q");
  });

  it("stopsAutomaticLinksAndMailAddresses", () => {
    expect(escapeMarkdown("see https://a.example and www.a.example")).toBe(
      "see https\\://a.example and www\\.a.example",
    );
    expect(escapeMarkdown("mail a@b.example")).toBe("mail a\\@b.example");
  });

  it("dropsControlFormatAndLoneSurrogateCharacters", () => {
    expect(escapeMarkdown("a\u0000b\u202Ec\uD800d\r\ne")).toBe("abcd\ne");
  });

  it("keepsAnOpenParenAfterABracketFromMakingALinkAcrossChunks", () => {
    expect(htmlText("]<b>(x)</b>")).toBe("\\]\\(x)");
  });
});
