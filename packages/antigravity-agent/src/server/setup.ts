import { prepareCliAgentConnection } from "@agents-in-the-cloud/agent/server";
import { agentsInTheCloudSystemPrompt } from "@agents-in-the-cloud/agent/server/system-prompt";
import { checkedWorkspaceShell, managedCliLaunchScript, type CliModelSettings } from "@agents-in-the-cloud/cli-agent/server";
import type { JsonObject } from "@agents-in-the-cloud/core";
import { createPiModelRuntime, installAntigravitySubscriptionAuth, requireProviderSubscription } from "@agents-in-the-cloud/llm/server";
import { Type } from "typebox";
import { Value } from "typebox/value";

export const agentTypeId = "antigravity";
export const label = "Antigravity";
export const agyExecutable = "/home/agents-in-the-cloud/.local/bin/agy";

export const renderedTranscriptInstructions = "Your replies are rendered as rich Markdown in AgentsInTheCloud's web transcript, not in a terminal. Where Antigravity's guidance about terminal output conflicts with this, follow AgentsInTheCloud's guidance.";

export const settings = {
  async renderFooter() { return ""; },
  async prepare(parameters?: JsonObject): Promise<CliModelSettings> {
    const selected: CliModelSettings = {};
    if (Value.Check(Type.String(), parameters?.model) && parameters.model.trim()) selected.model = parameters.model.trim();
    if (Value.Check(Type.String(), parameters?.thinkingLevel) && parameters.thinkingLevel.trim()) selected.thinkingLevel = parameters.thinkingLevel.trim();
    return selected;
  },
};

export async function requireSetup(): Promise<void> {
  await requireProviderSubscription(await createPiModelRuntime(), "antigravity", "Antigravity");
}

export function antigravityAppDataName(agentId: string): string {
  return `agents-in-the-cloud/${agentId}`;
}

export function antigravityAppDataDirectory(agentId: string): string {
  return `/home/agents-in-the-cloud/.gemini/${antigravityAppDataName(agentId)}`;
}

export async function prepareAntigravity(workspaceId: string, agentId: string): Promise<{ mcp: { url: string; token: string }; instructions: string }> {
  const [, connection] = await Promise.all([
    installAntigravitySubscriptionAuth(workspaceId, antigravityAppDataDirectory(agentId), await createPiModelRuntime()),
    prepareCliAgentConnection(workspaceId, agentId, agentsInTheCloudSystemPrompt),
    checkedWorkspaceShell(workspaceId, managedCliLaunchScript({ agent: "agy", args: ["--version"] })),
  ]);
  return {
    mcp: { url: connection.url, token: connection.token },
    instructions: [connection.instructions, renderedTranscriptInstructions].join("\n\n"),
  };
}
