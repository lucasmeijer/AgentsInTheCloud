import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineEntry, type Extension, type JsonObject, type NestedCallOptions, type NestedToolCall, type NestedToolExecutionResult, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME, createCodemodeExtension, type CodemodeToolInput } from "@earendil-works/pi-durable/codemode";
import type { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { isJsonObject } from "@agents-in-the-cloud/core";
import { isToolViewDetails, toolOutcomeLabel, type ToolViewDetails } from "@agents-in-the-cloud/agent/server/transcript";
import { WorkspaceFileSystem } from "@agents-in-the-cloud/builtin-agent/server/durable-workspace-files";
import { resolveScript, scriptFileDescription, type ReadScriptFile } from "./script-file.ts";

const textSchema = Type.String();
const outputValueSchema = Type.Object({ output: Type.String() });
const contentListSchema = Type.Array(Type.Union([Type.Object({ type: Type.Literal("text"), text: Type.String() }), Type.Object({ type: Type.String() })]));
const imageBlockSchema = Type.Object({ type: Type.Literal("image"), data: Type.String() });
const maxRecordedArgumentsChars = 64 * 1024;

export type CallStart = { phase: "start"; name: string; arguments?: JsonValue };
export type CallEnd = { phase: "end"; isError: boolean; cancelled: boolean; durationMs?: number; output?: string; error?: string; details?: JsonObject };

/**
 * One call a code mode script made, recorded when it starts and when it ends. A bookkeeping entry
 * without model payload, so it follows branches and survives the script being stopped, unlike the
 * script's own result, which lists no results and, for a stopped script, no calls. `callId` is the
 * code mode call's, `key` the nested call's.
 */
export type CodemodeCallRecord = { callId: string; key: string } & (CallStart | CallEnd);
export const codemodeCallEntry = defineEntry<CodemodeCallRecord>("agents-in-the-cloud.codemode-call");

function displayJson(value: JsonValue, indent?: number): string {
  return JSON.stringify(value, (_key: string, item: JsonValue) => Value.Check(imageBlockSchema, item) ? { ...item, data: `${item.data.length} base64 characters` } : item, indent);
}

function outputText(structuredOutput: NestedToolExecutionResult["structuredOutput"]): string | undefined {
  if (structuredOutput === undefined) return undefined;
  if (Value.Check(textSchema, structuredOutput)) return structuredOutput;
  if (Value.Check(outputValueSchema, structuredOutput)) return structuredOutput.output;
  if (Value.Check(contentListSchema, structuredOutput)) return structuredOutput.flatMap(item => "text" in item ? [item.text] : []).join("\n");
  return displayJson(structuredOutput, 2);
}

function callStart(name: string, argumentsJson: string): CallStart {
  return argumentsJson.length <= maxRecordedArgumentsChars ? { phase: "start", name, arguments: JSON.parse(argumentsJson) } : { phase: "start", name };
}

function callEnd(result: NestedToolExecutionResult): CallEnd {
  const end: CallEnd = { phase: "end", isError: result.isError, cancelled: result.diagnostics.some(diagnostic => diagnostic.code === "aborted") };
  const output = outputText(result.structuredOutput);
  const error = result.diagnostics.filter(diagnostic => diagnostic.severity === "error").map(diagnostic => diagnostic.message).join("\n");
  if (result.durationMs !== undefined) end.durationMs = result.durationMs;
  if (output !== undefined) end.output = output;
  if (error) end.error = error;
  if (isJsonObject(result.details)) end.details = result.details;
  return end;
}

export function callEndDetails(end: CallEnd): ToolViewDetails | undefined {
  const details = isToolViewDetails(end.details) ? end.details : undefined;
  return end.cancelled ? { ...details, aborted: true } : details;
}

function endSummary(end: CallEnd): string {
  const outcome = toolOutcomeLabel(callEndDetails(end), end.isError);
  return outcome === "failed" ? `failed: ${(end.error ?? end.output ?? "").split("\n")[0]!.slice(0, 200)}` : outcome || "ok";
}

function recordingCalls(api: ToolExecutionApi): ToolExecutionApi {
  async function executeTool(
    name: string,
    toolArgs: JsonObject,
    callContext: Context,
    options?: NestedCallOptions & { readonly wait?: true },
  ): Promise<NestedToolExecutionResult>;
  async function executeTool(
    name: string,
    toolArgs: JsonObject,
    callContext: Context,
    options: NestedCallOptions & { readonly wait: false },
  ): Promise<NestedToolCall>;
  async function executeTool(
    name: string,
    toolArgs: JsonObject,
    callContext: Context,
    options?: NestedCallOptions & { readonly wait?: boolean },
  ): Promise<NestedToolExecutionResult | NestedToolCall> {
    const key = options?.key;
    if (key === undefined) throw new Error("Code mode calls tools by key");
    const record = (data: CallStart | CallEnd) => api.commit(async tx => {
      await tx.appendEntry(codemodeCallEntry, api.conversationId, { data: { callId: api.callId, key, ...data } });
    }, callContext);
    const finish = async (result: NestedToolExecutionResult) => {
      const end = callEnd(result);
      await record(end);
      api.output(`finished ${key}: ${endSummary(end)}\n`);
      return result;
    };
    const argumentsJson = displayJson(toolArgs);
    await record(callStart(name, argumentsJson));
    api.output(`started ${key}: ${name} ${argumentsJson.slice(0, 200)}\n`);
    if (options?.wait === false) {
      const call = await api.executeTool(name, toolArgs, callContext, { ...options, wait: false });
      return { ...call, result: async (resultContext) => finish(await call.result(resultContext)) };
    }
    return finish(await api.executeTool(name, toolArgs, callContext, options ? { ...options, wait: true } : undefined));
  }
  return { ...api, executeTool };
}

/**
 * The code mode extension, with its tool running a script file a call names, saving script output files in the
 * workspace, and recording each call its scripts make. Each call also gets a line of running output, which a stopped
 * script's result keeps: the model then knows which calls ran, since their effects stay.
 */
export function createWorkspaceCodemodeExtension(workspaceId: string, sandbox: CodemodeSandbox, readScriptFile: ReadScriptFile): Extension {
  const extension = createCodemodeExtension({ sandbox });
  const env = new WorkspaceFileSystem(workspaceId);
  return { ...extension, tools: extension.tools?.map(tool => tool.name !== CODEMODE_TOOL_NAME ? tool : {
    ...tool,
    description: `${tool.description}\n\n${scriptFileDescription}`,
    execute: async (args, api, context) => {
      // SAFETY: the harness checked the arguments against the tool's parameters.
      const input = args as CodemodeToolInput;
      const script = await resolveScript(readScriptFile, input.code, api, context);
      if ("error" in script) return script.error;
      return await tool.execute({ code: script.code }, recordingCalls({ ...api, env }), context);
    },
  }) };
}
