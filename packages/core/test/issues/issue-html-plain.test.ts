import { expect, it } from "vitest";

import { htmlText } from "../../src/index";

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
