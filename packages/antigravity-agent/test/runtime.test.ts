import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("applies launch model and thinking level on new sessions and saves preferences on configure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "antigravity-runtime-"));
  try {
    const child = Bun.spawn([process.execPath, "-e", `
      import { expect, mock } from "bun:test";
      let currentModel = "gemini-4-neon";
      let currentThinking = "high";
      const rpcCalls = [];
      const preferences = [];
      const configOptions = () => [
        {
          id: "model", name: "Model", type: "select", currentValue: currentModel,
          options: [
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
          ],
        },
        {
          id: "thought_level", name: "Thinking Level", type: "select", currentValue: currentThinking,
          options: currentModel === "gemini-4-neon"
            ? [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }, { value: "xhigh", name: "Extra" }]
            : [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }],
        },
      ];
      mock.module(${JSON.stringify(join(import.meta.dir, "../src/server/setup.ts"))}, () => ({
        agentTypeId: "antigravity",
        label: "Antigravity",
        prepareAntigravity: async () => ({ mcp: { url: "http://127.0.0.1:2988/mcp", token: "tok" }, instructions: "inst" }),
        settings: {
          prepare: async (parameters = {}) => ({ model: parameters.model || undefined, thinkingLevel: parameters.thinkingLevel || undefined }),
          renderFooter: async () => "",
        },
      }));
      mock.module(${JSON.stringify(join(import.meta.dir, "../src/server/transport.ts"))}, () => ({
        openAntigravityTransport: async () => ({
          rpc: {
            async request(method, params) {
              rpcCalls.push({ method, params });
              if (method === "initialize") return { protocolVersion: 1 };
              if (method === "session/new") {
                currentModel = "gemini-4-neon";
                currentThinking = "high";
                return { sessionId: "sess-" + rpcCalls.length, configOptions: configOptions() };
              }
              if (method === "session/set_config_option") {
                if (params.configId === "model") {
                  currentModel = params.value;
                  currentThinking = "high";
                }
                if (params.configId === "thought_level") currentThinking = params.value;
                return { configOptions: configOptions() };
              }
              throw new Error("Unexpected RPC: " + method);
            },
            notify() {},
          },
          async close() {},
        }),
      }));
      const rendering = await import(${JSON.stringify(join(import.meta.dir, "../src/server/render.ts"))});
      mock.module(${JSON.stringify(join(import.meta.dir, "../src/server/render.ts"))}, () => ({ ...rendering, liveRegions: () => [] }));
      mock.module("@agents-in-the-cloud/agent/server/prompt-templates", () => ({ listPromptOnlyTemplates: async () => [] }));
      const llm = await import("@agents-in-the-cloud/llm/server");
      mock.module("@agents-in-the-cloud/llm/server", () => ({ ...llm, setAgentModelPreference: async (...args) => preferences.push(args) }));
      const events = { on() {}, async emit() {} };
      const { createAntigravityAgents } = await import(${JSON.stringify(join(import.meta.dir, "../src/server/runtime.ts"))});
      const agents = createAntigravityAgents(() => events);

      const agentId = await agents.create("ws-1", { model: "antigravity::claude-opus-5-5", thinkingLevel: "medium" });
      const runtime = await agents.ready("ws-1", agentId);
      expect(runtime.record.model).toBe("antigravity::claude-opus-5-5");
      expect(runtime.record.thinkingLevel).toBe("medium");
      expect(rpcCalls.filter(call => call.method === "session/set_config_option").map(call => [call.params.configId, call.params.value])).toEqual([
        ["model", "claude-opus-5-5"],
        ["thought_level", "medium"],
      ]);

      await runtime.configure({ model: "antigravity::gemini-4-neon", thinkingLevel: "xhigh" });
      expect(runtime.record.model).toBe("antigravity::gemini-4-neon");
      expect(runtime.record.thinkingLevel).toBe("xhigh");
      expect(preferences).toEqual([["antigravity", { provider: "antigravity", id: "gemini-4-neon" }, "xhigh"]]);

      rpcCalls.length = 0;
      await runtime.newConversation();
      expect(runtime.record.model).toBe("antigravity::gemini-4-neon");
      expect(runtime.record.thinkingLevel).toBe("xhigh");
      expect(rpcCalls.filter(call => call.method === "session/set_config_option").map(call => [call.params.configId, call.params.value])).toEqual([
        ["thought_level", "xhigh"],
      ]);

      await agents.disposeAll();
    `], { cwd: join(import.meta.dir, ".."), env: { ...process.env, ATELIER_DATA_DIR: directory }, stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
