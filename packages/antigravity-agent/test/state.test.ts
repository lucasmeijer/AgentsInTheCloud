import { expect, test } from "bun:test";
import { AntigravityState, projectAntigravityTurns } from "../src/server/state.ts";

test("folds streaming thoughts, tool calls, and text into working and final transcript items", () => {
  const state = new AntigravityState();
  const turn = state.startTurn("req-1", "Run echo hi", []);
  state.applyUpdate({ sessionUpdate: "usage_update", used: 1200, size: 10000 });
  state.applyUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Let me run " } });
  state.applyUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "echo hi." } });
  state.applyUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    name: "run_command",
    status: "in_progress",
    args: { CommandLine: "echo hi" },
  });

  const liveItems = projectAntigravityTurns(state.turns, true);
  expect(liveItems).toHaveLength(2);
  expect(liveItems[0]).toMatchObject({ type: "user", text: "Run echo hi" });
  expect(liveItems[1]).toMatchObject({
    type: "working",
    live: true,
    items: [
      { type: "thinking", text: "Let me run echo hi.", live: false },
      { type: "tool", tool: { callId: "call-1", name: "bash", args: { command: "echo hi" }, status: "running" } },
    ],
  });

  state.applyUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "call-1",
    status: "completed",
    rawOutput: { stdout: "hi\n" },
  });
  state.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done: " } });
  state.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "`hi`." } });
  state.finishTurn(turn, { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, thoughtTokens: 10 } });

  expect(state.contextUsed).toBe(1200);
  expect(state.contextSize).toBe(10000);
  expect(state.inputTokens).toBe(150);
  expect(state.outputTokens).toBe(30);

  const completed = projectAntigravityTurns(state.turns, false);
  expect(completed).toHaveLength(3);
  expect(completed[1]).toMatchObject({
    type: "working",
    live: false,
    hasFinalAnswer: true,
    items: [
      { type: "thinking", text: "Let me run echo hi.", live: false },
      { type: "tool", tool: { callId: "call-1", name: "bash", status: "ok", resultText: "hi\n" } },
    ],
  });
  expect(completed[2]).toMatchObject({ type: "text", text: "Done: `hi`.", final: true, live: false });
});

test("marks failed and cancelled turns without promoting partial text as a final answer", () => {
  const state = new AntigravityState();
  const turn = state.startTurn("req-2", "Do something", []);
  state.applyUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working on it..." } });
  state.failTurn(turn, "Quota exhausted");

  const items = projectAntigravityTurns(state.turns, false);
  expect(items.map(item => item.type)).toEqual(["user", "working", "error"]);
  expect(items[1]).toMatchObject({ type: "working", hasFinalAnswer: false });
  expect(items[2]).toMatchObject({ type: "error", text: "Quota exhausted" });
});
