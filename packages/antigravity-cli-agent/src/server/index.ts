import { createCliAgentModule, emptyAgentInput } from "@agents-in-the-cloud/cli-agent/server";
import { createPiModelRuntime, installSubscriptionCli, requireProviderSubscription } from "@agents-in-the-cloud/llm/server";
import { providerBrandIconHtml } from "@agents-in-the-cloud/shared";
import { antigravityLaunchScript } from "./launch-command.ts";
import { prepareAntigravitySession } from "./session.ts";
import { antigravityConversationId, antigravityHistoryFiles, loadAntigravityTranscript } from "./transcript.ts";

export const agentsInTheCloudServerModule = createCliAgentModule({
  id: "antigravity-cli", label: "Antigravity CLI", iconHtml: providerBrandIconHtml("antigravity", "Antigravity"),
  requireSetup: async () => requireProviderSubscription(await createPiModelRuntime(), "antigravity", "Antigravity"),
  settings: {
    async renderFooter() { return ""; },
    async prepare() { return {}; },
  },
  prepareWorkspace: async (workspaceId) => installSubscriptionCli(workspaceId, await createPiModelRuntime()),
  prepareSession: prepareAntigravitySession,
  launchScript: (input, imagePaths, _settings, session) => antigravityLaunchScript(input, imagePaths, session),
  resumeScript: async (workspaceId, _settings, session) => antigravityLaunchScript(emptyAgentInput(), [], session, await antigravityConversationId(workspaceId, session.id)),
  loadTranscript: loadAntigravityTranscript,
  historyFiles: antigravityHistoryFiles,
});
