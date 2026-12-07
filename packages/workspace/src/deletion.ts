import { existsSync } from "node:fs";
import { agentsInTheCloudDataPath, dockerHostAgentsInTheCloudDataPath, getAgentsInTheCloudRuntimeContext, requireDocker, type AgentsInTheCloudEventBus } from "@agents-in-the-cloud/core";

const workspaceFileDirectories = ["workspace-sockets", "workspaces"] as const;

/** Workspaces leave root-owned and read-only files behind, which this non-root process can't
 * delete. A root helper container from `image` removes them, staying on the workspace's own
 * filesystem so it never follows a mount out of it. */
export async function removeWorkspaceFiles(id: string, image: string, docker = requireDocker): Promise<void> {
  const runtime = getAgentsInTheCloudRuntimeContext();
  const directories = workspaceFileDirectories.filter(directory => existsSync(agentsInTheCloudDataPath(runtime, directory, id)));
  if (!directories.length) return;
  await docker([
    "run", "--rm", "--pull=never", "--network=none", "--user", "root", "--entrypoint", "rm",
    ...directories.flatMap(directory => ["--mount", `type=bind,src=${dockerHostAgentsInTheCloudDataPath(runtime, directory)},dst=/remove/${directory}`]),
    image, "--recursive", "--force", "--one-file-system", "--", ...directories.map(directory => `/remove/${directory}/${id}`),
  ]);
}

export async function removeWorkspaceResources(id: string, options: {
  containerExists: boolean;
  container: string;
  network: string;
  docker: typeof requireDocker;
  retire(): Promise<void>;
  disconnect(): void;
  removeFiles(): Promise<void>;
  events?: AgentsInTheCloudEventBus;
}): Promise<void> {
  await options.events?.emit("workspace_deleting", { workspaceId: id });
  if (options.containerExists) await options.docker(["rm", "-f", "--volumes", options.container]);
  const networks = await options.docker(["network", "ls", "--quiet", "--filter", `name=^${options.network.replaceAll(".", "\\.")}$`]);
  if (networks.stdout.trim()) await options.docker(["network", "rm", options.network]);
  await options.retire();
  options.disconnect();
  await options.removeFiles();
  await options.events?.emit("workspace_deleted", { workspaceId: id });
}
