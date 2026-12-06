import { chmod, lstat, readdir, rmdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { agentsInTheCloudDataPath, getAgentsInTheCloudRuntimeContext, type AgentsInTheCloudEventBus, type requireDocker } from "@agents-in-the-cloud/core";
import { hostAvailable, hostRequest } from "@agents-in-the-cloud/host/connection";

export async function removeLocalWorkspaceDirectory(path: string, device?: number): Promise<void> {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!stat) return;
  if (stat.isDirectory()) {
    if (device !== undefined && stat.dev !== device) throw new Error(`Cannot remove a mounted workspace directory: ${path}`);
    await chmod(path, (stat.mode & 0o777) | 0o700);
    for (const entry of await readdir(path)) await removeLocalWorkspaceDirectory(join(path, entry), stat.dev);
    await rmdir(path);
  } else {
    await rm(path, { force: true });
  }
}

export async function removeWorkspaceFiles(id: string): Promise<void> {
  const runtime = getAgentsInTheCloudRuntimeContext();
  if (runtime.dockerHostAgentsInTheCloudDataDir === "/data/app" && hostAvailable()) {
    await hostRequest({ operation: "delete-workspace-files", workspaceId: id });
    return;
  }
  for (const directory of ["workspace-sockets", "workspaces"]) {
    await removeLocalWorkspaceDirectory(agentsInTheCloudDataPath(runtime, directory, id));
  }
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
