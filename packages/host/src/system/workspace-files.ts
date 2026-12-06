import { lstat, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { command } from "./command.ts";
import { workspaceFileRemovalTimeoutMs } from "../protocol.ts";
import { isNotFoundError } from "@agents-in-the-cloud/core";

export function validateWorkspaceRemovalId(id: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id) || id === "identity-tombstones.json" || id === "identity-tombstones.lock") {
    throw new Error(`Invalid workspace removal id: ${id}`);
  }
}

export function mountedWorkspacePath(mountinfo: string, paths: readonly string[]): string | undefined {
  for (const line of mountinfo.trim().split("\n")) {
    const field = line.split(" ")[4];
    if (!field) continue;
    const mount = field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
    if (paths.some(path => mount === path || mount.startsWith(`${path}/`))) return mount;
  }
}

export async function removeWorkspaceFiles(id: string, options: {
  dataDirectory?: string;
  mountinfo?: () => Promise<string>;
  run?: typeof command;
} = {}): Promise<void> {
  validateWorkspaceRemovalId(id);
  const data = options.dataDirectory ?? "/data/app";
  const paths: string[] = [];
  for (const name of ["workspace-sockets", "workspaces"]) {
    const parent = resolve(data, name);
    let canonical: string;
    try { canonical = await realpath(parent); }
    catch (error) {
      if (isNotFoundError(error)) continue;
      throw error;
    }
    if (canonical !== parent) throw new Error(`Workspace removal parent must not contain symlinks: ${parent}`);
    const path = join(parent, id);
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (stat && !stat.isDirectory() && !stat.isSymbolicLink()) throw new Error(`Not a workspace directory: ${path}`);
    paths.push(path);
  }
  if (!paths.length) return;
  const mounted = mountedWorkspacePath(await (options.mountinfo ?? (() => readFile("/proc/self/mountinfo", "utf8")))(), paths);
  if (mounted) throw new Error(`Cannot delete workspace files while a filesystem is mounted at ${mounted}`);
  const run = options.run ?? command;
  const containers = await run(["docker", "ps", "--all", "--quiet", "--filter", `name=^/agents-in-the-cloud-${id.replaceAll(".", "\\.")}$`]);
  if (containers.trim()) throw new Error(`Cannot delete workspace files before removing its container: ${id}`);
  await run(["rm", "--recursive", "--force", "--one-file-system", "--", ...paths], workspaceFileRemovalTimeoutMs);
}
