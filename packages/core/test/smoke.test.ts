import { expect, it } from "vitest";

import { VERSION_PLACEHOLDER } from "../src/index";

it("core loads", () => expect(VERSION_PLACEHOLDER).toBe("core"));
