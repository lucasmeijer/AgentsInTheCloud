import { isJsonObject } from "@agents-in-the-cloud/core";
import type { ToolView, TranscriptItem, WorkingTranscriptItem } from "@agents-in-the-cloud/agent/server/transcript";
import { Type } from "typebox";
import { Value } from "typebox/value";
import type { AcpConfigOption, AcpPromptResult, AcpSessionUpdate } from "./acp.ts";

export interface StoredImage {
  data: string;
  mediaType: string;
}

type TurnBlock =
  | { kind: "thought"; key: string; text: string }
  | { kind: "text"; key: string; text: string }
  | { kind: "tool"; key: string; tool: ToolView };

export interface AntigravityTurn {
  id: string;
  userText: string;
  images: StoredImage[];
  startedAt: number;
  completedAt?: number;
  steered?: boolean;
  stopped?: boolean;
  error?: string;
  blocks: TurnBlock[];
}

export interface QueuedAntigravityInput {
  id: string;
  text: string;
  images: StoredImage[];
}

export interface AntigravityCommandInfo {
  name: string;
  description: string;
}

const commandArgsSchema = Type.Object({
  CommandLine: Type.String(),
});

const textBlockSchema = Type.Object({
  type: Type.Literal("text"),
  text: Type.String(),
});

const outputTextSchema = Type.Object({
  output: Type.Optional(Type.String()),
  stdout: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  content: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
});

function toolStatus(status: string | undefined): ToolView["status"] {
  if (status === "in_progress" || status === "pending") return "running";
  if (status === "failed" || status === "error" || status === "cancelled") return "error";
  return "ok";
}

type ToolUpdate = Extract<AcpSessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>;

function normalizeToolCall(update: ToolUpdate) {
  const args = update.args ?? update.rawInput;
  if (update.name === "run_command" && Value.Check(commandArgsSchema, args)) {
    return { name: "bash", args: { command: args.CommandLine } };
  }
  return { name: update.name ?? update.title ?? "tool", args: args ?? {} };
}

function formatToolOutput(update: Extract<AcpSessionUpdate, { sessionUpdate: "tool_call_update" }>): string {
  const { rawOutput, content } = update;
  if (Value.Check(Type.String(), rawOutput)) return rawOutput;
  if (Value.Check(outputTextSchema, rawOutput)) {
    const parts = [rawOutput.output, rawOutput.stdout, rawOutput.text, rawOutput.content, rawOutput.error].filter((part): part is string => Boolean(part));
    if (parts.length) return parts.join("\n");
  }
  if (Array.isArray(content) && content.length) {
    const texts = content.flatMap(entry => {
      if (Value.Check(textBlockSchema, entry)) return [entry.text];
      if (isJsonObject(entry) && Value.Check(textBlockSchema, entry.content)) return [entry.content.text];
      return [];
    });
    if (texts.length) return texts.join("\n");
  }
  if (rawOutput === undefined || rawOutput === null) return "";
  return JSON.stringify(rawOutput, null, 2);
}

export class AntigravityState {
  turns: AntigravityTurn[] = [];
  queuedInputs: QueuedAntigravityInput[] = [];
  notices: string[] = [];
  configOptions: AcpConfigOption[] = [];
  commands: AntigravityCommandInfo[] = [];
  contextUsed: number | null = null;
  contextSize: number | null = null;
  inputTokens: number | null = null;
  outputTokens: number | null = null;
  private blockSequence = 0;

  reset(clearQueued = true): void {
    this.turns = [];
    if (clearQueued) this.queuedInputs = [];
    this.notices = [];
    this.contextUsed = null;
    this.contextSize = null;
    this.inputTokens = null;
    this.outputTokens = null;
  }

  startTurn(id: string, userText: string, images: StoredImage[]): AntigravityTurn {
    const turn: AntigravityTurn = { id, userText, images, startedAt: Date.now(), blocks: [] };
    this.turns.push(turn);
    return turn;
  }

  markSteered(turn: AntigravityTurn): void {
    turn.steered = true;
    turn.completedAt ??= Date.now();
  }

  private settleRunningTools(turn: AntigravityTurn, status: "ok" | "error"): void {
    for (const entry of this.turns) {
      if (entry !== turn && !entry.steered) continue;
      for (const block of entry.blocks) {
        if (block.kind === "tool" && block.tool.status === "running") {
          block.tool.status = status;
        }
      }
    }
  }

  finishTurn(turn: AntigravityTurn, result: AcpPromptResult): void {
    turn.completedAt ??= Date.now();
    if (!turn.steered) {
      if (result.stopReason === "cancelled") turn.stopped = true;
      this.settleRunningTools(turn, turn.stopped ? "error" : "ok");
    }
    if (result.usage) {
      const input = (result.usage.inputTokens ?? 0) + (result.usage.cachedReadTokens ?? 0) + (result.usage.cachedWriteTokens ?? 0);
      const output = (result.usage.outputTokens ?? 0) + (result.usage.thoughtTokens ?? 0);
      this.inputTokens = (this.inputTokens ?? 0) + input;
      this.outputTokens = (this.outputTokens ?? 0) + output;
    }
  }

  failTurn(turn: AntigravityTurn, error: string): void {
    turn.completedAt = Date.now();
    turn.error = error;
    this.settleRunningTools(turn, "error");
  }

  addNotice(notice: string): void {
    if (!this.notices.includes(notice)) this.notices.push(notice);
  }

  setConfigOptions(options: AcpConfigOption[] | undefined): void {
    if (options) this.configOptions = options;
  }

  applyUpdate(update: AcpSessionUpdate): boolean {
    switch (update.sessionUpdate) {
      case "available_commands_update":
        this.commands = update.availableCommands.map(command => ({ name: command.name, description: command.description ?? "" }));
        return true;
      case "config_option_update":
        this.configOptions = update.configOptions;
        return false;
      case "usage_update":
        this.contextUsed = update.used;
        this.contextSize = update.size;
        return false;
      case "session_info_update":
        return false;
      case "user_message_chunk": {
        const last = this.turns.at(-1);
        if (last && last.blocks.length === 0 && last.completedAt === undefined) {
          last.userText += update.content.text;
        } else {
          if (last && last.completedAt === undefined) last.completedAt = Date.now();
          this.startTurn(`replay-${this.turns.length + 1}`, update.content.text, []);
        }
        return false;
      }
      case "agent_thought_chunk": {
        const turn = this.currentTurn();
        const last = turn.blocks.at(-1);
        if (last?.kind === "thought") last.text += update.content.text;
        else turn.blocks.push({ kind: "thought", key: `${turn.id}:thought:${++this.blockSequence}`, text: update.content.text });
        return false;
      }
      case "agent_message_chunk": {
        const turn = this.currentTurn();
        const last = turn.blocks.at(-1);
        if (last?.kind === "text") last.text += update.content.text;
        else turn.blocks.push({ kind: "text", key: `${turn.id}:text:${++this.blockSequence}`, text: update.content.text });
        return false;
      }
      case "tool_call":
      case "tool_call_update": {
        const existing = this.findToolBlock(update.toolCallId);
        const turn = this.currentTurn();
        const normalized = normalizeToolCall(update);
        const now = Date.now();
        if (existing) {
          if (update.name || update.title) existing.tool.name = normalized.name;
          if (update.args !== undefined || update.rawInput !== undefined) existing.tool.args = normalized.args;
          if (update.status) existing.tool.status = toolStatus(update.status);
          if (update.sessionUpdate === "tool_call_update") {
            const output = formatToolOutput(update);
            if (output) existing.tool.resultText = output;
          }
          if (existing.tool.status !== "running" && existing.tool.issuedAt !== undefined && existing.tool.durationMs === undefined) {
            existing.tool.durationMs = Math.max(0, now - existing.tool.issuedAt);
          }
        } else {
          const tool: ToolView = {
            callId: update.toolCallId,
            name: normalized.name,
            args: normalized.args,
            status: toolStatus(update.status ?? "in_progress"),
            issuedAt: now,
          };
          if (update.sessionUpdate === "tool_call_update") {
            const output = formatToolOutput(update);
            if (output) tool.resultText = output;
          }
          turn.blocks.push({ kind: "tool", key: `tool:${update.toolCallId}`, tool });
        }
        return false;
      }
    }
  }

  private findToolBlock(toolCallId: string): Extract<TurnBlock, { kind: "tool" }> | undefined {
    for (let index = this.turns.length - 1; index >= 0; index--) {
      const found = this.turns[index]!.blocks.find((block): block is Extract<TurnBlock, { kind: "tool" }> => block.kind === "tool" && block.tool.callId === toolCallId);
      if (found) return found;
    }
    return undefined;
  }

  private currentTurn(): AntigravityTurn {
    const last = this.turns.at(-1);
    if (last) return last;
    return this.startTurn(`turn-${this.turns.length + 1}`, "", []);
  }
}

export function projectAntigravityTurns(
  turns: readonly AntigravityTurn[],
  running: boolean,
  queuedInputs: readonly QueuedAntigravityInput[] = [],
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  turns.forEach((turn, turnIndex) => {
    const live = running && turn.completedAt === undefined && turnIndex === turns.length - 1;
    if (turn.userText || turn.images.length) {
      items.push({
        type: "user",
        key: `${turn.id}:user`,
        text: turn.userText,
        images: turn.images.map((_, index) => ({ entryId: turn.id, contentIndex: index })),
        timestamp: turn.startedAt,
      });
    }
    const activity: TranscriptItem[] = [];
    for (const [blockIndex, block] of turn.blocks.entries()) {
      const blockLive = live && blockIndex === turn.blocks.length - 1;
      if (block.kind === "thought") {
        if (block.text.trim()) activity.push({ type: "thinking", key: block.key, text: block.text, live: blockLive });
      } else if (block.kind === "text") {
        if (block.text.trim()) activity.push({ type: "text", key: block.key, text: block.text, final: false, live: blockLive });
      } else {
        activity.push({ type: "tool", key: block.key, tool: block.tool });
      }
    }
    const lastIndex = activity.findLastIndex(item => item.type !== "note" && item.type !== "message");
    const final = !live && !turn.steered && !turn.stopped && !turn.error && activity[lastIndex]?.type === "text"
      ? activity.splice(lastIndex, 1)[0]
      : undefined;
    if (final?.type === "text") final.final = true;

    const working: WorkingTranscriptItem = {
      type: "working",
      key: `${turn.id}:working`,
      startedAt: turn.startedAt,
      items: activity,
      hasFinalAnswer: Boolean(final),
      live,
    };
    if (!live) {
      const endedAt = turn.completedAt ?? turn.startedAt;
      if (turn.stopped || turn.error) working.stoppedAt = endedAt;
      else working.completedAt = endedAt;
    }
    if (activity.length || live) items.push(working);
    if (final) items.push(final);
    if (turn.error) items.push({ type: "error", key: `${turn.id}:error`, text: turn.error });
  });
  for (const queued of queuedInputs) {
    items.push({
      type: "user",
      key: `queued-${queued.id}`,
      text: queued.text,
      images: queued.images.map((_, index) => ({ entryId: `queued-${queued.id}`, contentIndex: index })),
      queued: { submissionId: queued.id, mode: "followUp", stranded: !running },
    });
  }
  return items;
}
