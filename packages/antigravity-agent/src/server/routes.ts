import { nativeImageResponse } from "@agents-in-the-cloud/cli-agent/server";
import { createNativeAgentRoutes, type NativeAgents } from "@agents-in-the-cloud/native-agent/server";
import { rendering } from "./render.ts";
import type { AntigravityRuntime } from "./runtime.ts";

export function antigravityRoutes(agents: NativeAgents<AntigravityRuntime>) {
  return createNativeAgentRoutes<AntigravityRuntime, never, { kind: "done" }>(agents, rendering, {
    unknownCommand: "Unknown Antigravity command",
    parseCommand: () => undefined,
    runCommand: async () => ({ kind: "done" }),
    renderCommandDialog: () => "",
    promptText: runtime => runtime.state.turns.map(turn => turn.userText).filter(Boolean).join("\n\n"),
    delivered: (runtime, requestId) => runtime.record.submissions.some(entry => entry.id === requestId),
    isHarnessCommand: (runtime, text) => runtime.isAntigravityCommand(text),
    newConversation: runtime => runtime.newConversation(),
    sessionImage(runtime, entryId, index) {
      const turn = runtime.state.turns.find(entry => entry.id === entryId);
      const image = turn?.images[index];
      return image ? nativeImageResponse(image.data, image.mediaType) : new Response("Image not found", { status: 404 });
    },
  });
}
