import { expect, test } from "bun:test";
import { chown, chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mountedWorkspacePath, removeWorkspaceFiles, validateWorkspaceRemovalId } from "./system/workspace-files.ts";
import { HostService } from "./system/service.ts";
import { parseHostRequest } from "./protocol.ts";
import { command } from "./system/command.ts";

test("the privileged operation accepts an ID, never an arbitrary path or command", async () => {
  for (const id of ["", ".", "..", "../sibling", "/etc", "a/b", "a\\b", "identity-tombstones.json", "identity-tombstones.lock"]) {
    expect(() => validateWorkspaceRemovalId(id)).toThrow();
  }
  for (const extra of [{ path: "/etc" }, { command: "sh" }]) {
    expect(() => parseHostRequest(JSON.stringify({ operation: "delete-workspace-files", workspaceId: "01234567", ...extra }))).toThrow();
  }
  let removed = "";
  const service = new HostService(async () => ({ sampledAt: "", durationMs: 0, metrics: [], sections: [] }), async () => {}, async id => { removed = id; });
  expect(await service.handle({ operation: "delete-workspace-files", workspaceId: "01234567" })).toBeNull();
  expect(removed).toBe("01234567");
});

test("cleanup refuses mount points including same-filesystem binds and escaped paths", () => {
  const target = "/data/app/workspaces/01234567";
  for (const mounted of [target, `${target}/work`, `${target}/space\\040here`]) {
    const text = `1 0 8:1 / ${mounted} rw - ext4 /dev/sda1 rw\n`;
    expect(mountedWorkspacePath(text, [target])).toBe(mounted.replace("\\040", " "));
  }
  expect(mountedWorkspacePath(`1 0 8:1 / ${target}-sibling rw - ext4 /dev/sda1 rw`, [target])).toBeUndefined();
});

test("reconnecting app requests share one removal and can retry a failed operation", async () => {
  const gate = Promise.withResolvers<void>();
  let attempts = 0;
  const service = new HostService(async () => ({ sampledAt: "", durationMs: 0, metrics: [], sections: [] }), async () => {}, async () => {
    attempts++;
    if (attempts === 1) { await gate.promise; throw new Error("interrupted removal"); }
  });
  const first = service.handle({ operation: "delete-workspace-files", workspaceId: "01234567" });
  const reconnected = service.handle({ operation: "delete-workspace-files", workspaceId: "01234567" });
  const failures = Promise.allSettled([first, reconnected]);
  expect(attempts).toBe(1);
  gate.resolve();
  expect((await failures).map(result => result.status)).toEqual(["rejected", "rejected"]);
  expect(await service.handle({ operation: "delete-workspace-files", workspaceId: "01234567" })).toBeNull();
  expect(attempts).toBe(2);
});

test("mount and parent-symlink validation happen before privileged removal", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-removal-boundary-")));
  const data = join(root, "data");
  let ran = false;
  const run = async () => { ran = true; return ""; };
  try {
    await mkdir(join(data, "workspaces", "01234567"), { recursive: true });
    await expect(removeWorkspaceFiles("01234567", { dataDirectory: data, run, mountinfo: async () => `1 0 8:1 / ${data}/workspaces/01234567/work rw - ext4 /dev/sda1 rw` })).rejects.toThrow("filesystem is mounted");
    expect(ran).toBe(false);
    await symlink(data, join(root, "linked"));
    await expect(removeWorkspaceFiles("01234567", { dataDirectory: join(root, "linked"), run })).rejects.toThrow("must not contain symlinks");
    expect(ran).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the privileged helper refuses deletion while the workspace container still exists", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-live-removal-")));
  try {
    await mkdir(join(root, "workspaces", "01234567"), { recursive: true });
    await expect(removeWorkspaceFiles("01234567", { dataDirectory: root, mountinfo: async () => "",
      async run(args) {
        expect(args[0]).toBe("docker");
        return "live-container-id";
      },
    })).rejects.toThrow("before removing its container");
    expect((await stat(join(root, "workspaces", "01234567"))).isDirectory()).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform !== "linux" || process.getuid?.() !== 0)("root cleanup removes root-owned read-only data, preserves outside targets, and is repeatable", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-root-removal-")));
  const workspace = join(root, "workspaces", "01234567");
  const outside = join(root, "outside");
  const run = (args: string[], timeout?: number) => args[0] === "docker" ? Promise.resolve("") : command(args, timeout);
  try {
    await mkdir(join(workspace, "prefix", "nested"), { recursive: true });
    await mkdir(join(root, "workspace-sockets", "01234567"), { recursive: true });
    await mkdir(join(root, "workspaces", "89abcdef"));
    await mkdir(outside);
    await writeFile(join(outside, "keep"), "outside", { mode: 0o400 });
    await writeFile(join(workspace, "prefix", "nested", "root-owned"), "fixture");
    await symlink(outside, join(workspace, "escape"));
    await chown(join(workspace, "prefix"), 0, 0);
    await chmod(join(workspace, "prefix", "nested"), 0o000);
    await chmod(join(workspace, "prefix"), 0o555);
    await removeWorkspaceFiles("01234567", { dataDirectory: root, run });
    await expect(lstat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(join(root, "workspace-sockets", "01234567"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(join(root, "workspaces", "89abcdef"))).isDirectory()).toBe(true);
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("outside");
    expect((await stat(join(outside, "keep"))).mode & 0o777).toBe(0o400);
    await removeWorkspaceFiles("01234567", { dataDirectory: root, run });
    await symlink(outside, workspace);
    await removeWorkspaceFiles("01234567", { dataDirectory: root, run });
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("outside");
  } finally { await rm(root, { recursive: true, force: true }); }
});
