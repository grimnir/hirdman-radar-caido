import { describe, expect, it } from "vitest";

import { messageOf } from "../src/state/errors";

const OWNER =
  "RPC function 'findSubdomains' threw an error: Open a Caido project first. at here (plugin:11422:33)";

describe("messageOf", () => {
  it("leaves only the plugin's own sentence of Caido's RPC error", () => {
    expect(messageOf(new Error(OWNER))).toBe("Open a Caido project first.");
  });

  it("strips the wrapper of another function and an error without a stack location", () => {
    expect(
      messageOf(new Error("RPC function 'checkHosts' threw an error: Nope.")),
    ).toBe("Nope.");
    expect(
      messageOf(
        new Error("RPC function 'x' threw an error: A. at f (plugin:1:2)"),
      ),
    ).toBe("A.");
  });

  it("strips a stack of several lines and a location without a function", () => {
    expect(
      messageOf(
        new Error(
          "RPC function 'f' threw an error: Line one.\nLine two.\n    at here (plugin:1:2)\n    at plugin:3:4",
        ),
      ),
    ).toBe("Line one.\nLine two.");
  });

  it("leaves a message without the wrapper unchanged", () => {
    expect(messageOf(new Error("The clipboard is denied."))).toBe(
      "The clipboard is denied.",
    );
    expect(messageOf("plain text")).toBe("plain text");
    expect(messageOf(new Error("Failed at step (plugin:x)"))).toBe(
      "Failed at step (plugin:x)",
    );
  });

  it("does not over-strip a nested 'threw an error' in the plugin's own text", () => {
    expect(
      messageOf(
        new Error(
          "RPC function 'a' threw an error: The server said RPC function 'b' threw an error: busy. at here (plugin:5:6)",
        ),
      ),
    ).toBe("The server said RPC function 'b' threw an error: busy.");
    expect(
      messageOf(
        new Error("It threw an error: RPC function 'b' threw an error: x"),
      ),
    ).toBe("It threw an error: RPC function 'b' threw an error: x");
  });

  it("strips async and native frames, and keeps the text when nothing else is left", () => {
    expect(
      messageOf(
        new Error(
          "RPC function 'f' threw an error: Oops. at async run (plugin:1:2) at fn (native)",
        ),
      ),
    ).toBe("Oops.");
    const bare = "RPC function 'f' threw an error: at here (plugin:1:2)";
    expect(messageOf(new Error(bare))).toBe(bare);
  });

  it("handles the owner's exact string", () => {
    expect(messageOf(new Error(OWNER))).not.toContain("RPC");
  });
});
