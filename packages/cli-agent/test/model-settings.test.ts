import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("CLI model preferences persist across processes, remain Agent-type-specific, and validate availability", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cli-model-preferences-"));
  async function run(script: string) {
    const child = Bun.spawn([process.execPath, "-e", `
      import { expect, mock } from "bun:test";
      const llm = await import("@agents-in-the-cloud/llm/server");
      let enabledModels = [{ provider: "example", id: "first", label: "First" }, { provider: "example", id: "second", label: "Second" }];
      let available = new Set(["first", "second"]);
      let levels = ["low", "medium", "high"];
      mock.module("@agents-in-the-cloud/llm/server", () => ({
        ...llm,
        createPiModelRuntime: async () => ({ getModel: () => ({}), getProviderAuthStatus: () => ({ configured: true }) }),
        getEnabledModels: async () => enabledModels,
        providerAvailability: async () => new Map([["example", { modelIds: available, connection: "connected" }]]),
        modelThinkingLevels: async () => levels,
        hasConnectedModelProvider: () => true,
      }));
      const { createCliModelSettings } = await import(${JSON.stringify(join(import.meta.dir, "../src/server/model-settings.ts"))});
      const settings = (agentTypeId = "pi") => createCliModelSettings({ agentTypeId, label: agentTypeId, mapThinkingLevel: level => level });
      ${script}
    `], { cwd: join(import.meta.dir, ".."), env: { ...process.env, ATELIER_DATA_DIR: directory }, stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" });
  }
  try {
    await run(`
      expect(await settings().prepare()).toEqual({ model: "example::first", thinkingLevel: "medium" });
      expect(await settings().prepare({ model: "example::second", thinkingLevel: "high" })).toEqual({ model: "example::second", thinkingLevel: "high" });
    `);
    await run(`
      expect(await settings().prepare()).toEqual({ model: "example::second", thinkingLevel: "high" });
      expect(await settings("codex-cli").prepare()).toEqual({ model: "example::first", thinkingLevel: "medium" });
      expect(await settings().prepare({ model: "example::first", thinkingLevel: "low" })).toEqual({ model: "example::first", thinkingLevel: "low" });
      expect(await settings().prepare({ model: "example::second" })).toEqual({ model: "example::second", thinkingLevel: "high" });
      await expect(settings().prepare({ model: "example::missing" })).rejects.toThrow("Choose an available enabled");
      await expect(settings().prepare({ thinkingLevel: "invalid" })).rejects.toThrow("Unsupported");
      expect(await settings().prepare()).toEqual({ model: "example::second", thinkingLevel: "high" });
      levels = ["low", "medium"];
      expect(await settings().prepare()).toEqual({ model: "example::second", thinkingLevel: "medium" });
      available = new Set(["first"]);
      expect(await settings().prepare()).toEqual({ model: "example::first", thinkingLevel: "low" });
      available = new Set();
      expect(await settings().prepare()).toEqual({ model: undefined, thinkingLevel: undefined });
    `);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Antigravity model settings render launch pickers, validate choices, and persist per Agent type", async () => {
  const directory = await mkdtemp(join(tmpdir(), "antigravity-model-settings-"));
  try {
    const child = Bun.spawn([process.execPath, "-e", `
      import { expect, mock } from "bun:test";
      const llm = await import("@agents-in-the-cloud/llm/server");
      let catalog = {
        connected: true,
        defaultModelId: "claude-opus-5-5",
        models: [
          { id: "claude-opus-5-5", name: "Claude Opus 5.5", thinkingLevels: ["low", "medium", "high"] },
          { id: "gemini-4-neon", name: "Gemini 4 Neon", thinkingLevels: ["low", "medium", "high", "xhigh"] },
        ],
      };
      mock.module("@agents-in-the-cloud/llm/server", () => ({
        ...llm,
        createPiModelRuntime: async () => ({}),
        getAntigravityModelCatalog: async () => catalog,
      }));
      const { createAntigravityModelSettings } = await import(${JSON.stringify(join(import.meta.dir, "../src/server/model-settings.ts"))});
      const nativeSettings = createAntigravityModelSettings({ agentTypeId: "antigravity", label: "Antigravity" });
      const cliSettings = createAntigravityModelSettings({ agentTypeId: "antigravity-cli", label: "Antigravity CLI" });

      const footer = await nativeSettings.renderFooter({ frameId: "launch_composer_settings", formId: "launch_composer_form", url: "/launch-composer/settings", query: new URLSearchParams() });
      expect(footer).toContain("Gemini 4 Neon");
      expect(footer).toContain("Claude Opus 5.5");
      expect(footer).toContain('value="antigravity::gemini-4-neon"');
      expect(footer).toContain('<option value="medium" selected>medium</option>');
      expect(footer).toContain('<option value="xhigh">xhigh</option>');

      const switchedFooter = await nativeSettings.renderFooter({ frameId: "launch_composer_settings", formId: "launch_composer_form", url: "/launch-composer/settings", query: new URLSearchParams({ model: "antigravity::claude-opus-5-5" }) });
      expect(switchedFooter).toContain('value="antigravity::claude-opus-5-5"');
      expect(switchedFooter).toContain('<option value="medium" selected>medium</option>');
      expect(switchedFooter).not.toContain('<option value="xhigh">');

      expect(await nativeSettings.prepare({ model: "claude-opus-5-5", thinkingLevel: "high" })).toEqual({ model: "antigravity::claude-opus-5-5", thinkingLevel: "high" });
      expect(await nativeSettings.prepare()).toEqual({ model: "antigravity::claude-opus-5-5", thinkingLevel: "high" });
      expect(await cliSettings.prepare()).toEqual({ model: "antigravity::gemini-4-neon", thinkingLevel: "medium" });

      await expect(nativeSettings.prepare({ model: "antigravity::missing" })).rejects.toThrow("Choose an available Antigravity model");
      await expect(nativeSettings.prepare({ model: "antigravity::claude-opus-5-5", thinkingLevel: "xhigh" })).rejects.toThrow("Unsupported Antigravity thinking level");

      const readOnly = await nativeSettings.renderFooter({ frameId: "launch_composer_settings", formId: "launch_composer_form", url: "/launch-composer/settings", query: new URLSearchParams({ model: "antigravity::claude-opus-5-5", thinkingLevel: "high" }), readOnly: true });
      expect(readOnly).toContain("Claude Opus 5.5");
      expect(readOnly).toContain("high");

      catalog = { connected: false, models: [] };
      const disconnectedFooter = await nativeSettings.renderFooter({ frameId: "launch_composer_settings", formId: "launch_composer_form", url: "/launch-composer/settings", query: new URLSearchParams() });
      expect(disconnectedFooter).toContain("Connect a model");
      expect(disconnectedFooter).toContain('data-model-ready="false"');
    `], { cwd: join(import.meta.dir, ".."), env: { ...process.env, ATELIER_DATA_DIR: directory }, stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
