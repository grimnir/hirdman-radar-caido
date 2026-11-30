import { describe, expect, it } from "vitest";

import { htmlText, plainHtml } from "../../src/index";

// Ported from IssueHtmlPlainTest. Burp showed HTML; here the server HTML becomes escaped Markdown text, so an expected
// value that held an entity or a tag is translated to the escaped form (marked "translated").

it("allowedTagsBecomeLinesAndBulletsAndTheRestIsTextAsItWasWritten", () => {
  // translated: "&" is written as "&amp;" in Markdown text
  expect(
    htmlText(
      "<p>Found <b>12</b> records.</p><p>First<br><ul><li>a</li><li>b &amp; c</li></ul>Last</p>",
    ),
  ).toBe("Found 12 records.\n\nFirst\n- a\n- b &amp; c\nLast");
  // translated: the angle brackets are escaped
  expect(htmlText("<script>alert(1)</script>")).toBe(
    "&lt;script&gt;alert(1)&lt;/script&gt;",
  );
  // translated: the angle brackets are escaped and "://" cannot start an automatic link
  expect(htmlText('<img src="http://evil.example/x"> it&#39;s')).toBe(
    '&lt;img src="http\\://evil.example/x"&gt; it\'s',
  );
});

it("linksKeepTheirTextAndLoseTheAddressTag", () => {
  expect(htmlText('See <a href="https://owasp.org/x">the guide</a>.')).toBe(
    "See the guide.",
  );
  // translated: where links are allowed, the address stays as a Markdown link
  expect(
    htmlText('See <a href="https://owasp.org/x">the guide</a>.', {
      links: true,
    }),
  ).toBe("See [the guide](https://owasp.org/x).");
});

it("nothingMeansNothing", () => {
  expect(htmlText(undefined)).toBe("");
  expect(htmlText("  <p></p> ")).toBe("");
  expect(htmlText("a&nbsp;b")).not.toContain("&");
});

// The plain-text twin of IssueHtml.plain: the text a text area shows, never Markdown, and not cut at 2000 characters.
describe("plainHtml", () => {
  it("allowedTagsBecomeLinesAndBulletsAndTheRestIsTextAsItWasWritten", () => {
    expect(
      plainHtml(
        "<p>Found <b>12</b> records.</p><p>First<br><ul><li>a</li><li>b &amp; c</li></ul>Last</p>",
      ),
    ).toBe("Found 12 records.\n\nFirst\n- a\n- b & c\nLast");
    expect(plainHtml("<script>alert(1)</script>")).toBe(
      "<script>alert(1)</script>",
    );
    expect(plainHtml('<img src="http://evil.example/x"> it&#39;s')).toBe(
      '<img src="http://evil.example/x"> it\'s',
    );
  });

  it("linksKeepTheirTextAndLoseTheAddressTag", () => {
    expect(plainHtml('See <a href="https://owasp.org/x">the guide</a>.')).toBe(
      "See the guide.",
    );
  });

  it("nothingMeansNothing", () => {
    expect(plainHtml(undefined)).toBe("");
    expect(plainHtml("  <p></p> ")).toBe("");
    expect(plainHtml("a&nbsp;b")).not.toContain("&");
  });

  it("aLongRemediationIsShownWhole", () => {
    const text = `${"step ".repeat(1000)}LAST`;
    expect(plainHtml(`<p>${text}</p>`)).toBe(text);
  });

  it("textFullOfMarkdownCharactersIsNotEscapedOrCut", () => {
    const text = `${"a_b*c ".repeat(300)}TAIL`;
    expect(plainHtml(text)).toBe(text);
  });

  it("indentationAndEmptyItemsStay", () => {
    expect(plainHtml("line1<br>   indented")).toBe("line1\n   indented");
    expect(plainHtml("<ul><li></li><li>b</li></ul>")).toBe("- \n- b");
  });

  it("htmlBeyondTenThousandCharactersIsIgnored", () => {
    expect(plainHtml("x".repeat(10_050))).toBe("x".repeat(10_000));
  });
});
