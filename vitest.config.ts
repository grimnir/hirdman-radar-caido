import path from "node:path";

import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "core", root: "packages/core", environment: "node" } },
      {
        test: {
          name: "backend",
          root: "packages/backend",
          environment: "node",
          passWithNoTests: true,
        },
      },
      {
        plugins: [vue()],
        resolve: {
          alias: [
            {
              find: "@",
              replacement: path.resolve(__dirname, "packages/frontend/src"),
            },
          ],
        },
        test: {
          name: "frontend",
          root: "packages/frontend",
          environment: "happy-dom",
          passWithNoTests: true,
        },
      },
    ],
  },
});
