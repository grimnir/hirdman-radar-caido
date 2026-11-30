import { expect, it } from "vitest";

import { extract, sha256 } from "../support/contract-fixtures";

// not ported: the updateContract Gradle task (main, sourceNote, git show of the server document): it is build
//   tooling around the extraction, not behaviour of the plugin.

const DOC = `# Title
## \`GET /api/v1/meta\`
\`\`\`json
{"contact": "someone@corp.example", "notes": ["write to a@example.org"]}
\`\`\`
Text.
\`\`\`bash
curl https://example.com
\`\`\`
### Other
\`\`\`json
{"events": […]}
\`\`\`
\`\`\`json
{"a": 1}
\`\`\`
\`\`\`json
{"b": 2}
\`\`\`
`;

it("json blocks become fixtures named by their heading", () => {
  const x = extract(DOC);
  expect(x.fixtures.map((f) => f.name)).toEqual([
    "get-api-v1-meta",
    "other-2",
    "other-3",
  ]);
  expect(x.skipped).toEqual(["other (document line 11)"]);
});

it("emails are replaced and counted", () => {
  const x = extract(DOC);
  expect(JSON.stringify(x.fixtures[0]?.json)).toBe(
    '{"contact":"user@example.com","notes":["write to user@example.com"]}',
  );
  expect(x.emails).toBe(2);
});

it("anything else that looks real stops the run", () => {
  for (const value of [
    "203.0.113.7",
    "0123456789abcdef0123456789abcdef",
    "api_key: abc",
    "shop.customer.invalid",
  ]) {
    const doc = `## H\n\`\`\`json\n{"v": "${value}"}\n\`\`\`\n`;
    expect(() => extract(doc), value).toThrow(/fixture h/);
  }
});

it("the hash is sha256 of the text", () => {
  expect(sha256("abc")).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});
