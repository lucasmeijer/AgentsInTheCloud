import { expect, test } from "bun:test";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentsInTheCloudEventBus } from "@agents-in-the-cloud/core";
import { removeLocalWorkspaceDirectory, removeWorkspaceResources } from "../src/deletion.ts";

test.skipIf(process.getuid?.() === 0)("non-root cleanup removes nested read-only and unsearchable Wine prefix directories", async () => {
  expect(process.getuid?.()).not.toBe(0);
  const root = await mkdtemp(join(tmpdir(), "workspace-readonly-"));
  const prefix = join(root, "workspace", "work", "prefix-template");
  const nested = join(prefix, "drive_c", "users", "steamuser");
  try {
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "profile"), "fixture");
    await chmod(nested, 0o000);
    await chmod(join(prefix, "drive_c", "users"), 0o555);
    await chmod(join(prefix, "drive_c"), 0o555);
    await chmod(prefix, 0o555);
    await expect(rm(join(root, "workspace"), { recursive: true, force: true })).rejects.toThrow();
    await removeLocalWorkspaceDirectory(join(root, "workspace"));
    await expect(lstat(join(root, "workspace"))).rejects.toMatchObject({ code: "ENOENT" });
    await removeLocalWorkspaceDirectory(join(root, "workspace"));
  } finally { await removeLocalWorkspaceDirectory(root); }
});

test("local cleanup unlinks symlinks and hard links without changing outside data or permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "workspace-links-"));
  const outside = join(root, "outside");
  const workspace = join(root, "workspace");
  try {
    await mkdir(outside);
    await mkdir(workspace);
    await writeFile(join(outside, "keep"), "important", { mode: 0o400 });
    await link(join(outside, "keep"), join(workspace, "hard-link"));
    await symlink(outside, join(workspace, "outside"));
    await symlink("..", join(workspace, "parent"));
    await chmod(outside, 0o555);
    await removeLocalWorkspaceDirectory(workspace);
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("important");
    expect((await stat(outside)).mode & 0o777).toBe(0o555);
    expect((await stat(join(outside, "keep"))).mode & 0o777).toBe(0o400);
    await symlink(outside, workspace);
    await removeLocalWorkspaceDirectory(workspace);
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("important");
  } finally { await removeLocalWorkspaceDirectory(root); }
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
      await removeLocalWorkspaceDirectory(root);
    },
  });
  try {
    await writeFile(join(root, "partial"), "fixture");
    await expect(remove()).rejects.toThrow("cleanup interrupted");
    expect(calls).toEqual(["deleting", "container", "network", "retired", "disconnected"]);
    fail = false;
    await remove();
    expect(calls.slice(5)).toEqual(["deleting", "retired", "disconnected", "deleted"]);
  } finally { await removeLocalWorkspaceDirectory(root); }
});
