import { attachedImageNotes, managedCliLaunchScript, cliPromptText, type CliAgentSession } from "@agents-in-the-cloud/cli-agent/server";
import type { WorkspaceAgentInput } from "@agents-in-the-cloud/shared";
import { workspaceRoot } from "@agents-in-the-cloud/workspace";
import { antigravityPluginScript } from "./plugin.ts";

export function antigravityLaunchScript(input: WorkspaceAgentInput, imagePaths: string[], session: CliAgentSession, conversationId?: string): string {
  const prompt = cliPromptText(input, attachedImageNotes(imagePaths));
  const settings = { trustedWorkspaces: [workspaceRoot] };
  const args = ["--dangerously-skip-permissions", "--settings", JSON.stringify(settings), ...(conversationId ? ["--conversation", conversationId] : []), ...(prompt ? [`--prompt-interactive=${prompt}`] : [])];
  return managedCliLaunchScript({ agent: "agy", args, setup: antigravityPluginScript() });
}
