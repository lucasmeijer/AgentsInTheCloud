import { describe, expect, spyOn, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import * as modelState from "../../src/server/model-state.ts";
import { titleModelProvider } from "../../src/server/slug-suggestion.ts";

const catalogueModel = (provider: string, id: string): Model<Api> => ({ provider, id, name: id, api: "openai-completions", baseUrl: "https://example.test", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 });
const runtime = {
  getAvailable: async (provider?: string) => provider === "anthropic" ? [catalogueModel("anthropic", "claude")] : [],
  checkAuth: async () => ({ type: "oauth" as const }),
};

describe("title model provider", () => {
  test("names with the Agent's own provider when it has models", async () => {
    expect(await titleModelProvider(runtime, { provider: "anthropic", id: "claude-opus" })).toEqual({ provider: "anthropic", id: "claude-opus" });
  });

  test("names CLI-only providers such as Antigravity with the default model", async () => {
    const resolve = spyOn(modelState, "resolveNewWorkspaceAgentModel").mockResolvedValue({ provider: "anthropic", id: "claude" });
    try {
      expect(await titleModelProvider(runtime, { provider: "antigravity", id: "gemini-3-pro" })).toEqual({ provider: "anthropic", id: "claude" });
    } finally {
      resolve.mockRestore();
    }
  });
});
