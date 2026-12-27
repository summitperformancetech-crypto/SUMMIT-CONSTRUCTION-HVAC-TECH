// Real, paid smoke test for lib/perplexityAgent.ts. Deliberately NOT under
// lib/ - vitest.config.ts's `include` only matches "lib/**/*.test.mts", so
// `npm test` never picks this up and spends money automatically. Run it
// explicitly and on purpose:
//
//   npx vitest run scripts/smoke-test-perplexity.test.mts
//
// Needs PERPLEXITY_API_KEY in the environment (e.g. from .env.local via
// `set -a; source .env.local; set +a` first, since vitest doesn't load it
// on its own). Skips with a clear message instead of failing when the key
// isn't set, so a plain `npm test` run elsewhere is never blocked by this
// file existing.
//
// Cost: one call at effort "fast" (the cheapest tier - $0.001 web_search
// fee plus a small amount of token cost, typically a fraction of a cent).
// Never print the key. Tier 0 accounts are rate-limited to 1 request/
// second account-wide, so this makes exactly one real call.
import { describe, it, expect } from "vitest";
import { askPerplexityAgent } from "../lib/perplexityAgent";

const hasKey = Boolean(process.env.PERPLEXITY_API_KEY);

describe.skipIf(!hasKey)("Perplexity Agent API smoke test (real network call, real cost)", () => {
  it(
    "answers a simple web-grounded question with at least one source",
    async () => {
      const result = await askPerplexityAgent(
        "What is the latest stable LTS release of Node.js? Answer in one sentence.",
        { effort: "fast" },
      );

      console.log("status:", result.status);
      console.log("text:", result.text);
      console.log("sources:", result.sources.map((s) => s.url));
      console.log("cost (USD):", result.costUsd);

      expect(result.status).toBe("completed");
      expect(result.text.length).toBeGreaterThan(0);
      expect(result.sources.length).toBeGreaterThan(0);
    },
    30000,
  );
});

if (!hasKey) {
  describe("Perplexity Agent API smoke test", () => {
    it.skip("skipped: PERPLEXITY_API_KEY is not set in this environment", () => {});
  });
}
