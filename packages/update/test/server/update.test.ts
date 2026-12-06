import { createAgentsInTheCloudEventBus } from "@agents-in-the-cloud/core";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UpdateManager, createUpdateRouteHandler, type UpdateManagerDeps } from "../../src/server/index.ts";
import type { ImageMetadata } from "../../src/server/registry.ts";
import { readStoredUpdateChannel, writeStoredUpdateChannel } from "../../src/server/settings-store.ts";
import { readSystemVersion, requestSupervisorUpdate } from "../../src/server/supervisor.ts";
import { requiredSystemVersion } from "@agents-in-the-cloud/shared/system-version";

function context() {
  const sidebar: string[] = [];
  const broadcasts: string[] = [];
  return {
    sidebar,
    broadcasts,
    ctx: {
      events: createAgentsInTheCloudEventBus(),
      registry: { setAgentBusy: () => {}, requestSurfaceAttention: () => undefined, requestAttention: () => undefined },
      globalSidebarContributions: { set: (_id: string, html?: string, regions?: readonly import("@agents-in-the-cloud/shared").LiveRegion[]) => {
        sidebar.push(html ?? "");
        broadcasts.push(regions?.map(region => region.html).join("") ?? "");
      } },
      createWorkView: async () => {},
      presentWorkView: async () => {},
      invalidateWorkspace: () => {},
      deleteCurrentWorkspace: async () => ({ deleted: false, blocked: false }),
      registerSocketHandler: () => {},
      publishWorkspacePort: async () => { throw new Error("not used"); },
      publishWorkspaceFiles: async () => { throw new Error("not used"); },
      registerWorkspaceAppResolver: () => {},
      registerProvisioningHook: () => {},
      onWorkspaceRemoved: () => {},
    },
  };
}

function noInterval() {}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const oldDigest = `sha256:${"a".repeat(64)}`;
const newDigest = `sha256:${"b".repeat(64)}`;
const newerDigest = `sha256:${"c".repeat(64)}`;
const exact = `ghcr.io/lucasmeijer/agents-in-the-cloud@${newDigest}`;
function manager(extra: UpdateManagerDeps = {}) {
  return new UpdateManager({
    detectRuntime: async () => ({ currentDigest: oldDigest }),
    fetchMetadata: async () => ({ digest: newDigest, requiredSystemVersion: 0 }),
    prepareUpdate: async (reference) => ({ reference, imageId: "sha256:prepared-image-id" }),
    readSystemVersion: async () => requiredSystemVersion,
    setInterval: noInterval, ...extra,
  });
}
test("System-managed apps record their repositories for installer updates; others don't", async () => {
  let recorded = 0;
  await manager({ writeRepositories: async () => { recorded += 1; } }).initialize(context().ctx);
  await manager({ detectRuntime: async () => undefined, writeRepositories: async () => { recorded += 1; } }).initialize(context().ctx);
  expect(recorded).toBe(1);
});
test("non-System installations neither discover updates nor accept update operations", async () => {
  const instance = manager({ detectRuntime: async () => undefined, fetchMetadata: async () => { throw new Error("must not check"); } });
  await instance.initialize(context().ctx);
  expect(instance.snapshot().selfUpdatable).toBe(false);
  expect(() => instance.startPull()).toThrow("System-managed");
  const route = createUpdateRouteHandler(instance);
  for (const path of ["/update/start", "/update/restart", "/update/check-now", "/settings/update-channel"]) {
    const url = new URL(path, "http://localhost");
    expect((await route(new Request(url, { method: "POST" }), url))!.status).toBe(409);
  }
});
test("an update needing a newer System is offered normally; choosing it points to the installer instead of downloading", async () => {
  const { ctx, sidebar, broadcasts } = context();
  const instance = manager({ readSystemVersion: async () => requiredSystemVersion, fetchMetadata: async () => ({ digest: newDigest, requiredSystemVersion: requiredSystemVersion + 1 }), prepareUpdate: async () => { throw new Error("must not download"); } });
  await instance.initialize(ctx);
  expect(instance.snapshot()).toMatchObject({ state: "available", systemOutdated: false });
  expect(broadcasts.at(-1)!).toContain("Get update");
  expect(broadcasts.at(-1)!).not.toContain("Download update");
  expect(broadcasts.at(-1)!).not.toContain("installer");

  await instance.startPull();
  expect(instance.snapshot().state).toBe("installer_required");
  for (const html of [sidebar.at(-1)!, broadcasts.at(-1)!]) {
    expect(html).toContain("To get this version, run the installer again");
    expect(html).toContain("curl -fsSL https://agentsinthecloud.com/install.sh | bash");
    expect(html).not.toContain("Get update");
  }
  await instance.checkNow();
  expect(instance.snapshot().state).toBe("installer_required");

  const route = createUpdateRouteHandler(instance);
  const url = new URL("http://localhost/update/dismiss-installer");
  expect((await route(new Request(url, { method: "POST" }), url))!.status).toBe(200);
  expect(instance.snapshot().state).toBe("available");
  expect(broadcasts.at(-1)!).toContain("Get update");
});
test("an app running on an older System keeps asking for the installer, whatever the updater is doing", async () => {
  const { ctx, sidebar, broadcasts } = context();
  const instance = manager({ readSystemVersion: async () => requiredSystemVersion - 1, fetchMetadata: async () => ({ digest: oldDigest, requiredSystemVersion: 0 }) });
  await instance.initialize(ctx);
  expect(instance.snapshot()).toMatchObject({ state: "idle", systemOutdated: true });
  for (const html of [sidebar.at(-1)!, broadcasts.at(-1)!]) {
    expect(html).toContain("Finish updating");
    expect(html).toContain("Existing workspaces will survive but be interrupted.");
    expect(html).toContain("curl -fsSL https://agentsinthecloud.com/install.sh | bash");
  }
});
test("System reports its version through the supervisor; older Systems report none", async () => {
  expect(await readSystemVersion(async () => Response.json({ systemVersion: 4, healthy: true }))).toBe(4);
  expect(await readSystemVersion(async () => Response.json({ healthy: true }))).toBe(0);
  await expect(readSystemVersion(async () => new Response("", { status: 503 }))).rejects.toThrow("Supervisor status failed: 503");
});
test("download remains in progress until all preparation completes; restart uses the exact prepared image", async () => {
  const gate = deferred();
  const requests: string[] = [];
  const instance = manager({ prepareUpdate: async (reference, progress) => {
    expect(reference).toBe(exact);
    progress({ kind: "progress", percent: 60, message: "Downloading workspace image" });
    await gate.promise;
    return { reference, imageId: "sha256:prepared-image-id" };
  }, requestUpdate: async (image) => { requests.push(image); } });
  await instance.initialize(context().ctx);
  const pull = instance.startPull();
  expect(instance.startPull()).toBe(pull);
  expect(instance.snapshot()).toMatchObject({ state: "pulling", percent: 60 });
  await expect(instance.restart()).rejects.toThrow("No prepared update");
  await expect(instance.setUpdateChannel("latest")).rejects.toThrow("in progress");
  gate.resolve(); await pull;
  expect(instance.snapshot().state).toBe("ready_to_restart");
  await instance.restart();
  expect(requests).toEqual(["sha256:prepared-image-id"]);
  expect(instance.snapshot().state).toBe("restarting");
  await expect(instance.restart()).rejects.toThrow("already in progress");
});
test("preparation failure keeps the old app running and offers a retry", async () => {
  let attempts = 0;
  const instance = manager({ prepareUpdate: async (reference) => {
    if (++attempts === 1) throw new Error("workspace image unavailable");
    return { reference, imageId: "sha256:prepared" };
  }, requestUpdate: async () => { throw new Error("must not restart while preparing"); } });
  await instance.initialize(context().ctx);
  await instance.startPull();
  expect(instance.snapshot()).toMatchObject({ state: "failed", error: "workspace image unavailable" });
  await expect(instance.restart()).rejects.toThrow("No prepared update");
  await instance.startPull();
  expect(instance.snapshot()).toMatchObject({ state: "ready_to_restart", error: undefined });
});
test("supervisor failure keeps prepared image available for retry", async () => {
  let requests = 0;
  const instance = manager({ requestUpdate: async () => { if (++requests === 1) throw new Error("supervisor busy"); } });
  await instance.initialize(context().ctx); await instance.startPull();
  await expect(instance.restart()).rejects.toThrow("supervisor busy");
  expect(instance.snapshot()).toMatchObject({ state: "ready_to_restart", error: "supervisor busy" });
  await instance.restart();
  expect(requests).toBe(2);
});
test("restart route acknowledges same-origin reload only after supervisor acceptance", async () => {
  const accepted = deferred();
  const instance = manager({ requestUpdate: async () => accepted.promise });
  await instance.initialize(context().ctx); await instance.startPull();
  const route = createUpdateRouteHandler(instance);
  const url = new URL("https://agents-in-the-cloud.example/update/restart?surface=settings");
  const pending = route(new Request(url, { method: "POST" }), url);
  expect(instance.snapshot().state).toBe("restarting");
  accepted.resolve();
  const response = (await pending)!;
  expect(response.status).toBe(204);
  expect(response.headers.get("x-agents-in-the-cloud-reload")).toBe("true");
  expect(response.headers.has("location")).toBe(false);
});
test("background checks cannot replace a pinned download or prepared target", async () => {
  const pendingCheck = deferred<ImageMetadata>();
  let checks = 0;
  const instance = manager({ fetchMetadata: async () => ++checks === 1 ? { digest: newDigest, requiredSystemVersion: 0 } : pendingCheck.promise });
  await instance.initialize(context().ctx);
  const stale = instance.checkNow();
  await instance.startPull();
  pendingCheck.resolve({ digest: newerDigest, requiredSystemVersion: 0 });
  await stale;
  await instance.checkNow();
  expect(instance.snapshot().target!.digest).toBe(newDigest);
  expect(instance.snapshot().state).toBe("ready_to_restart");
  expect(checks).toBe(2);
});
test("channel changes persist, discard prior prepared images, and survive manager restart", async () => {
  const previous = process.env.ATELIER_DATA_DIR;
  const directory = await mkdtemp(join(tmpdir(), "agents-in-the-cloud-update-settings-"));
  process.env.ATELIER_DATA_DIR = directory;
  try {
    await writeStoredUpdateChannel("stable");
    expect(JSON.parse(await readFile(join(directory, "update.json"), "utf8"))).toEqual({ releaseChannel: "stable" });
    const dependencies = { readChannel: readStoredUpdateChannel, writeChannel: writeStoredUpdateChannel };
    const instance = manager(dependencies);
    await instance.initialize(context().ctx); await instance.startPull();
    await instance.setUpdateChannel("latest");
    await expect(instance.restart()).rejects.toThrow("No prepared update");
    const restarted = manager(dependencies);
    await restarted.initialize(context().ctx);
    expect(restarted.snapshot().updateChannel).toBe("latest");
    expect(JSON.parse(await readFile(join(directory, "update.json"), "utf8"))).toEqual({ releaseChannel: "latest" });
  } finally {
    if (previous === undefined) delete process.env.ATELIER_DATA_DIR; else process.env.ATELIER_DATA_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
test("a superseded channel check cannot publish success or failure", async () => {
  for (const fail of [false, true]) {
    const pending = deferred<ImageMetadata>();
    const instance = manager({ readChannel: async () => "stable", fetchMetadata: async (channel) => channel === "latest" ? pending.promise : { digest: newDigest, requiredSystemVersion: 0 } });
    await instance.initialize(context().ctx);
    const stale = instance.setUpdateChannel("latest");
    await Bun.sleep(0);
    await instance.setUpdateChannel("stable");
    const snapshot = instance.snapshot();
    if (fail) pending.reject(new Error("registry failed")); else pending.resolve({ digest: newerDigest, requiredSystemVersion: 0 });
    await stale;
    expect(instance.snapshot()).toEqual(snapshot);
  }
});
test("supervisor protocol sends only immutable image ID and requires acceptance", async () => {
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe("http://127.0.0.1:3001/update");
    expect(JSON.parse(String(init!.body))).toEqual({ image: "sha256:prepared" });
    return Response.json({ accepted: true }, { status: 202 });
  });
  await requestSupervisorUpdate("sha256:prepared", fetcher);
  await expect(requestSupervisorUpdate("sha256:prepared", async () => new Response("busy", { status: 409 }))).rejects.toThrow("busy");
});

test("new installations discover latest updates and pin their immutable image", async () => {
  const channels: string[] = [];
  const prepared: string[] = [];
  const instance = manager({
    readChannel: async () => undefined,
    fetchMetadata: async (channel) => { channels.push(channel); return { digest: newDigest, requiredSystemVersion: 0 }; },
    prepareUpdate: async (reference) => { prepared.push(reference); return { reference, imageId: "sha256:latest-image" }; },
  });
  expect(instance.snapshot().updateChannel).toBe("latest");
  await instance.initialize(context().ctx);
  expect(instance.snapshot()).toMatchObject({ updateChannel: "latest", state: "available" });
  expect(channels).toEqual(["latest"]);
  await instance.startPull();
  expect(prepared).toEqual([exact]);
  expect(instance.snapshot().state).toBe("ready_to_restart");
});

test.each(["stable", "latest"] as const)("stored %s channel overrides the latest default", async (channel) => {
  const channels: string[] = [];
  const instance = manager({
    readChannel: async () => channel,
    fetchMetadata: async (selected) => { channels.push(selected); return { digest: newDigest, requiredSystemVersion: 0 }; },
  });
  await instance.initialize(context().ctx);
  expect(instance.snapshot().updateChannel).toBe(channel);
  expect(channels).toEqual([channel]);
});

test("switching from stable to latest persists the channel and refreshes the target", async () => {
  const previous = process.env.ATELIER_DATA_DIR;
  const directory = await mkdtemp(join(tmpdir(), "agents-in-the-cloud-latest-settings-"));
  process.env.ATELIER_DATA_DIR = directory;
  try {
    await writeStoredUpdateChannel("stable");
    const channels: string[] = [];
    const dependencies = {
      readChannel: readStoredUpdateChannel,
      writeChannel: writeStoredUpdateChannel,
      fetchMetadata: async (channel: "stable" | "latest") => {
        channels.push(channel);
        return { digest: channel === "latest" ? newerDigest : newDigest, requiredSystemVersion: 0 };
      },
    };
    const instance = manager(dependencies);
    await instance.initialize(context().ctx);
    await instance.startPull();
    await instance.setUpdateChannel("latest");
    expect(channels).toEqual(["stable", "latest"]);
    expect(instance.snapshot()).toMatchObject({ updateChannel: "latest", state: "available", target: { digest: newerDigest } });
    await expect(instance.restart()).rejects.toThrow("No prepared update");
    expect(await readStoredUpdateChannel()).toBe("latest");
    const restarted = manager(dependencies);
    await restarted.initialize(context().ctx);
    expect(restarted.snapshot().updateChannel).toBe("latest");
  } finally {
    if (previous === undefined) delete process.env.ATELIER_DATA_DIR; else process.env.ATELIER_DATA_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
