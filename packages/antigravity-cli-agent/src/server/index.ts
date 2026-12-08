import { createAntigravityModelSettings, createCliAgentModule, emptyAgentInput } from "@agents-in-the-cloud/cli-agent/server";
import { createPiModelRuntime, installSubscriptionCli, requireProviderSubscription } from "@agents-in-the-cloud/llm/server";
import { providerBrandIconHtml } from "@agents-in-the-cloud/shared";
import { antigravityLaunchScript } from "./launch-command.ts";
import { prepareAntigravitySession } from "./session.ts";
import { antigravityConversationId, antigravityHistoryFiles, loadAntigravityTranscript } from "./transcript.ts";

const antigravityCliModelSettings = createAntigravityModelSettings({
  agentTypeId: "antigravity-cli",
  label: "Antigravity CLI",
});

export const agentsInTheCloudServerModule = createCliAgentModule({
  id: "antigravity-cli", label: "Antigravity CLI", iconHtml: providerBrandIconHtml("antigravity", "Antigravity"),
  requireSetup: async () => requireProviderSubscription(await createPiModelRuntime(), "antigravity", "Antigravity"),
  settings: antigravityCliModelSettings,
  prepareWorkspace: async (workspaceId) => installSubscriptionCli(workspaceId, await createPiModelRuntime()),
  prepareSession: prepareAntigravitySession,
  launchScript: (input, imagePaths, settings, session) => antigravityLaunchScript(input, imagePaths, settings, session),
  resumeScript: async (workspaceId, settings, session) => antigravityLaunchScript(emptyAgentInput(), [], settings, session, await antigravityConversationId(workspaceId, session.id)),
  loadTranscript: loadAntigravityTranscript,
  historyFiles: antigravityHistoryFiles,
});
