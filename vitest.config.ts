import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "core", root: "packages/core", environment: "node" } },
      { test: { name: "backend", root: "packages/backend", environment: "node", passWithNoTests: true } },
      { test: { name: "frontend", root: "packages/frontend", environment: "happy-dom", passWithNoTests: true } },
    ],
  },
});
