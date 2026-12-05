import { createCliAgentModule, emptyAgentInput } from "@agents-in-the-cloud/cli-agent/server";
import { providerBrandIconHtml } from "@agents-in-the-cloud/shared";
import { antigravityLaunchScript } from "./launch-command.ts";
import { prepareAntigravitySession } from "./session.ts";
import { antigravityConversationId, antigravityHistoryFiles, loadAntigravityTranscript } from "./transcript.ts";

// Antigravity signs in and picks its model inside the CLI, with the person's own Google
// account. AgentsInTheCloud never handles those credentials.
export const agentsInTheCloudServerModule = createCliAgentModule({
  id: "antigravity-cli", label: "Antigravity CLI", iconHtml: providerBrandIconHtml("gemini", "Antigravity"),
  requireSetup: async () => {},
  settings: {
    async renderFooter() { return ""; },
    async prepare() { return {}; },
  },
  prepareSession: prepareAntigravitySession,
  launchScript: (input, imagePaths, _settings, session) => antigravityLaunchScript(input, imagePaths, session),
  resumeScript: async (workspaceId, _settings, session) => antigravityLaunchScript(emptyAgentInput(), [], session, await antigravityConversationId(workspaceId, session.id)),
  loadTranscript: loadAntigravityTranscript,
  historyFiles: antigravityHistoryFiles,
});
