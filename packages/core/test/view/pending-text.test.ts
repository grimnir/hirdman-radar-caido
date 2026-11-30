import { describe, expect, it } from "vitest";

import { pendingText } from "../../src/index";

// New for Caido (design 6.3): findings of a job whose project is not open wait, and the jobs strip says so.

describe("pending findings text", () => {
  it("names the count and the project the findings wait for", () => {
    expect(pendingText(3, "Client A")).toBe(
      "3 findings wait until Client A is open",
    );
    expect(pendingText(1, "Client A")).toBe(
      "1 finding waits until Client A is open",
    );
  });

  it("a project whose name is not known is another project, and its name is one line", () => {
    expect(pendingText(2, undefined)).toBe(
      "2 findings wait until another project is open",
    );
    expect(pendingText(2, "")).toBe(
      "2 findings wait until another project is open",
    );
    expect(pendingText(2, "A\nB")).toBe("2 findings wait until A B is open");
  });

  it("findings that wait for their host's scope make the count an upper bound", () => {
    expect(pendingText(1, "Client A", 2)).toBe(
      "Up to 3 findings wait until Client A is open",
    );
    expect(pendingText(0, "Client A", 1)).toBe(
      "Up to 1 finding waits until Client A is open",
    );
    expect(pendingText(3, "Client A", 0)).toBe(
      "3 findings wait until Client A is open",
    );
  });
});
