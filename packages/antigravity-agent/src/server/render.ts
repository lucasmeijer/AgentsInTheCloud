import { createNativeAgentRendering } from "@agents-in-the-cloud/native-agent/server";
import type { AntigravityRuntime } from "./runtime.ts";
import { projectAntigravityTurns } from "./state.ts";

export const rendering = createNativeAgentRendering<AntigravityRuntime>({
  channelName: "antigravity-agent",
  routeSegment: "antigravity-agents",
  transcript: runtime => projectAntigravityTurns(runtime.state.turns, runtime.isTurnRunning),
  stats(runtime) {
    const selection = runtime.selection;
    return {
      contextPercent: runtime.contextPercent,
      compactAvailable: !runtime.isTurnRunning,
      inputTokens: runtime.state.inputTokens,
      outputTokens: runtime.state.outputTokens,
      cost: null,
      modelName: runtime.selectedModelName,
      thinkingLevel: selection.thinkingLevel,
      thinkingLevels: selection.thinkingLevels,
      models: selection.models,
      connectedProvider: true,
    };
  },
});

export const liveRegions = (runtime: AntigravityRuntime) => rendering.liveRegions(runtime);
