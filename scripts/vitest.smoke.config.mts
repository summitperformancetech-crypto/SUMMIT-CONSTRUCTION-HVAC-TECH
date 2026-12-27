import { defineConfig } from "vitest/config";
import path from "node:path";

// Separate from the root vitest.config.ts on purpose: that config's
// `include` only matches lib/**/*.test.mts, so real-money smoke tests
// under scripts/ are never picked up by a plain `npm test`. This config
// exists only to let `npm run smoke:perplexity` run them on purpose.
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, ".."),
    },
  },
  test: {
    environment: "node",
    include: ["scripts/**/*.test.mts"],
  },
});
