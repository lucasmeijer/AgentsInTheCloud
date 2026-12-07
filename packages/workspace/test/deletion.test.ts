import { afterEach, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentsInTheCloudEventBus } from "@agents-in-the-cloud/core";
import { removeWorkspaceFiles, removeWorkspaceResources } from "../src/deletion.ts";

const environment = { data: process.env.ATELIER_DATA_DIR, dockerHost: process.env.ATELIER_DOCKER_HOST_DATA_DIR };
afterEach(() => {
  for (const [name, value] of [["ATELIER_DATA_DIR", environment.data], ["ATELIER_DOCKER_HOST_DATA_DIR", environment.dockerHost]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("a root helper container removes the workspace's files on its own filesystem, using Docker host paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-files-"));
  process.env.ATELIER_DATA_DIR = root;
  process.env.ATELIER_DOCKER_HOST_DATA_DIR = "/docker-host/data";
  const calls: string[][] = [];
  const docker = async (args: string[]) => { calls.push(args); return { stdout: "", stderr: "", exitCode: 0 }; };
  try {
    await removeWorkspaceFiles("01234567", "helper:image", docker);
    expect(calls).toEqual([]);
    await mkdir(join(root, "workspaces", "01234567"), { recursive: true });
    await removeWorkspaceFiles("01234567", "helper:image", docker);
    await mkdir(join(root, "workspace-sockets", "01234567"), { recursive: true });
    await removeWorkspaceFiles("01234567", "helper:image", docker);
    expect(calls).toEqual([
      ["run", "--rm", "--pull=never", "--network=none", "--user", "root", "--entrypoint", "rm",
        "--mount", "type=bind,src=/docker-host/data/workspaces,dst=/remove/workspaces",
        "helper:image", "--recursive", "--force", "--one-file-system", "--", "/remove/workspaces/01234567"],
      ["run", "--rm", "--pull=never", "--network=none", "--user", "root", "--entrypoint", "rm",
        "--mount", "type=bind,src=/docker-host/data/workspace-sockets,dst=/remove/workspace-sockets",
        "--mount", "type=bind,src=/docker-host/data/workspaces,dst=/remove/workspaces",
        "helper:image", "--recursive", "--force", "--one-file-system", "--", "/remove/workspace-sockets/01234567", "/remove/workspaces/01234567"],
    ]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("deletion retries after partial removal without announcing completion until files are gone", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-delete-retry-"));
  const events = createAgentsInTheCloudEventBus();
  const calls: string[] = [];
  let containerExists = true;
  let networkExists = true;
  let fail = true;
  events.on("workspace_deleting", () => { calls.push("deleting"); });
  events.on("workspace_deleted", async () => {
    await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
    calls.push("deleted");
  });
  const remove = () => removeWorkspaceResources("01234567", {
    containerExists, container: "container", network: "network", events,
    async docker(args) {
      if (args[0] === "rm") { containerExists = false; calls.push("container"); }
      if (args[0] === "network" && args[1] === "rm") { networkExists = false; calls.push("network"); }
      return { stdout: args[1] === "ls" && networkExists ? "network-id" : "", stderr: "", exitCode: 0 };
    },
    async retire() { calls.push("retired"); },
    disconnect() { calls.push("disconnected"); },
    async removeFiles() {
      await rm(join(root, "partial"), { force: true });
      if (fail) throw new Error("cleanup interrupted");
      await rm(root, { recursive: true, force: true });
    },
  });
  try {
    await writeFile(join(root, "partial"), "fixture");
    await expect(remove()).rejects.toThrow("cleanup interrupted");
    expect(calls).toEqual(["deleting", "container", "network", "retired", "disconnected"]);
    fail = false;
    await remove();
    expect(calls.slice(5)).toEqual(["deleting", "retired", "disconnected", "deleted"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
