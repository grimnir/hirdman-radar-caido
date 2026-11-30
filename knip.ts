import type { RawConfigurationOrFn } from "knip/dist/types/config.js";

const config: RawConfigurationOrFn = {
  workspaces: {
    ".": {
      entry: ["caido.config.ts", "eslint.config.mjs", "vitest.config.ts"],
      ignoreDependencies: ["@vue/test-utils"],
    },
    "packages/core": {
      entry: ["src/index.ts", "test/**/*.test.ts"],
      project: ["src/**/*.ts", "test/**/*.ts"],
    },
    "packages/shared": {
      entry: ["src/index.ts", "tsdown.config.ts"],
      project: ["src/**/*.ts"],
    },
    "packages/backend": {
      // The caido-* fakes are reached through the vitest alias for Caido's runtime modules.
      entry: ["src/index.ts", "test/**/*.test.ts", "test/fakes/caido-*.ts"],
      project: ["src/**/*.ts", "test/**/*.ts"],
      ignoreDependencies: ["caido"],
    },
    "packages/frontend": {
      entry: ["src/index.ts"],
      project: ["src/**/*.{ts,tsx,vue}"],
    },
  },
};

export default config;
