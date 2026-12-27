// Web-grounded answers via Perplexity's Agent API (POST /v1/agent, aliased
// as /v1/responses), through the official SDK (@perplexity-ai/perplexity_ai)
// rather than a hand-rolled fetch wrapper - its generated types
// (node_modules/@perplexity-ai/perplexity_ai/dist/generated/api.d.ts) were
// read directly to confirm every field name below against the real
// package, not guessed from docs prose.
//
// Real-money warning: the web_search tool this always requests costs
// $0.0025/call ($0.001 on effort "fast"), on top of per-token model cost,
// billed to the caller's own Perplexity API organization - this is not a
// free call. A Tier 0 account is rate-limited to 1 request/second,
// shared across every key in the org; the SDK retries 429s with backoff
// on its own (ClientOptions.maxRetries, default 2), so this module does
// not reimplement that - it only enriches a RateLimitError that survives
// those retries with the server's own Retry-After value before rethrowing.
import Perplexity, { RateLimitError } from "@perplexity-ai/perplexity_ai";

export type PerplexityEffort = "fast" | "low" | "medium" | "high" | "xhigh" | "ultra";

export type PerplexityAgentSource = {
  url: string;
  title: string;
  snippet: string;
};

export type PerplexityAgentAnswer = {
  responseId: string;
  /** "completed" | "failed" | "in_progress" | "queued" | "cancelled" | "requires_action" */
  status: string;
  text: string;
  sources: PerplexityAgentSource[];
  costUsd: number | null;
};

export type AskPerplexityAgentOptions = {
  /** Bundles a default model/tools/step budget. Ignored if `model` is set - the two are mutually exclusive on the wire, matching the Agent API's own "model overrides effort's default model" rule. Defaults to "low". */
  effort?: PerplexityEffort;
  model?: string;
  instructions?: string;
  maxSteps?: number;
  /** Chains onto a prior response for multi-turn use. */
  previousResponseId?: string;
  /** Overrides PERPLEXITY_API_KEY - mainly for tests. */
  apiKey?: string;
};

function requireClient(apiKeyOverride?: string): Perplexity {
  const apiKey = apiKeyOverride ?? process.env.PERPLEXITY_API_KEY;
  if (!apiKey) {
    throw new Error("PERPLEXITY_API_KEY is not configured on the server");
  }
  return new Perplexity({ apiKey });
}

/**
 * Ask one web-grounded question through Perplexity's Agent API. Always
 * requests the web_search tool - without it the Agent API answers from
 * the model alone with no citations (its own quickstart's explicit
 * warning), which isn't what "web-grounded" means here.
 */
export async function askPerplexityAgent(
  input: string,
  opts: AskPerplexityAgentOptions = {},
): Promise<PerplexityAgentAnswer> {
  const client = requireClient(opts.apiKey);

  // Not type-annotated as ResponsesCreateParams: that type's `stream`
  // field is optional on both the streaming and non-streaming overloads,
  // so an explicit annotation erases the "no stream key at all" shape
  // TS needs to pick the non-streaming overload (the one returning
  // output_text directly rather than a Stream). Letting the literal
  // infer keeps that overload resolution working; `satisfies` still
  // checks the shape against the real SDK type.
  const body = {
    input,
    tools: [{ type: "web_search" }],
    ...(opts.model ? { model: opts.model } : { effort: opts.effort ?? "low" }),
    ...(opts.instructions ? { instructions: opts.instructions } : {}),
    ...(opts.maxSteps ? { max_steps: opts.maxSteps } : {}),
    ...(opts.previousResponseId ? { previous_response_id: opts.previousResponseId } : {}),
  } satisfies Omit<Perplexity.Responses.ResponsesCreateParams, "stream">;

  let response;
  try {
    response = await client.responses.create(body);
  } catch (err) {
    if (err instanceof RateLimitError) {
      const retryAfter = err.headers?.get("retry-after");
      throw new Error(
        `Perplexity Agent API rate limit exceeded${retryAfter ? ` - retry after ${retryAfter}s` : ""}: ${err.message}`,
      );
    }
    throw err;
  }

  const sources: PerplexityAgentSource[] = [];
  for (const item of response.output) {
    if (item.type === "search_results") {
      for (const r of item.results) {
        sources.push({ url: r.url, title: r.title, snippet: r.snippet });
      }
    }
  }

  return {
    responseId: response.id,
    status: response.status,
    text: response.output_text,
    sources,
    costUsd: response.usage?.cost?.total_cost ?? null,
  };
}
