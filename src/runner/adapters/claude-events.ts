import { z } from 'zod';

import {
  EventType,
  JSON_VALUE_SCHEMA,
  type JsonValue,
  type MoiraiEvent,
  type Usage,
} from '../../runs/model.js';

// These schemas parse EXTERNAL `claude` output, so they are deliberately tolerant
// (`z.object` strips unknown keys) rather than strict.

const TEXT_BLOCK = z.object({ type: z.literal('text'), text: z.string() });
const THINKING_BLOCK = z.object({ type: z.literal('thinking'), thinking: z.string() });
const TOOL_USE_BLOCK = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: JSON_VALUE_SCHEMA.optional(),
});
const TOOL_RESULT_BLOCK = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: JSON_VALUE_SCHEMA.optional(),
});

const ASSISTANT_LINE = z.object({
  type: z.literal('assistant'),
  message: z.object({ content: z.array(z.unknown()).default([]) }),
});
const USER_LINE = z.object({
  type: z.literal('user'),
  message: z.object({ content: z.array(z.unknown()).default([]) }),
});
const RESULT_LINE = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  result: z.string().optional(),
  structured_output: JSON_VALUE_SCHEMA.optional(),
  total_cost_usd: z.number().optional(),
  usage: z
    .object({ input_tokens: z.number().optional(), output_tokens: z.number().optional() })
    .optional(),
  session_id: z.string().optional(),
  is_error: z.boolean().optional(),
});
const INIT_LINE = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  session_id: z.string().optional(),
});

/** The outcome of one Claude invocation, returned when the stream ends. */
export interface ClaudeStreamSummary {
  sessionId?: string;
  output?: JsonValue;
  usd?: number;
  usage?: Usage;
  isError: boolean;
}

type ToolNames = Map<string, string>;

/**
 * Map the NDJSON output of one `claude` invocation into node-scoped {@link MoiraiEvent}s,
 * returning a {@link ClaudeStreamSummary} (output, cost, session id, error) at the end.
 * Unrecognized lines and content blocks are ignored.
 */
export async function* mapClaudeStream(
  nodeId: string,
  lines: AsyncIterable<unknown>,
): AsyncGenerator<MoiraiEvent, ClaudeStreamSummary> {
  const toolNames: ToolNames = new Map();
  const summary: ClaudeStreamSummary = { isError: false };

  for await (const line of lines) {
    const assistant = ASSISTANT_LINE.safeParse(line);
    if (assistant.success) {
      yield* mapAssistantBlocks(nodeId, assistant.data.message.content, toolNames);
      continue;
    }

    const user = USER_LINE.safeParse(line);
    if (user.success) {
      yield* mapUserBlocks(nodeId, user.data.message.content, toolNames);
      continue;
    }

    const result = RESULT_LINE.safeParse(line);
    if (result.success) {
      yield* mapResult(nodeId, result.data, summary);
      continue;
    }

    const init = INIT_LINE.safeParse(line);
    if (init.success && init.data.session_id !== undefined) {
      summary.sessionId = init.data.session_id;
    }
  }

  return summary;
}

function* mapAssistantBlocks(
  nodeId: string,
  blocks: unknown[],
  toolNames: ToolNames,
): Generator<MoiraiEvent> {
  for (const block of blocks) {
    const text = TEXT_BLOCK.safeParse(block);
    if (text.success) {
      yield { type: EventType.NodeToken, nodeId, text: text.data.text };
      continue;
    }

    const thinking = THINKING_BLOCK.safeParse(block);
    if (thinking.success) {
      yield { type: EventType.NodeThinking, nodeId, text: thinking.data.thinking };
      continue;
    }

    const toolUse = TOOL_USE_BLOCK.safeParse(block);
    if (toolUse.success) {
      toolNames.set(toolUse.data.id, toolUse.data.name);
      yield {
        type: EventType.NodeToolUse,
        nodeId,
        tool: toolUse.data.name,
        input: toolUse.data.input ?? null,
      };
    }
  }
}

function* mapUserBlocks(
  nodeId: string,
  blocks: unknown[],
  toolNames: ToolNames,
): Generator<MoiraiEvent> {
  for (const block of blocks) {
    const toolResult = TOOL_RESULT_BLOCK.safeParse(block);
    if (toolResult.success) {
      const tool = toolNames.get(toolResult.data.tool_use_id) ?? toolResult.data.tool_use_id;
      yield {
        type: EventType.NodeToolResult,
        nodeId,
        tool,
        output: toolResult.data.content ?? null,
      };
    }
  }
}

function* mapResult(
  nodeId: string,
  data: z.infer<typeof RESULT_LINE>,
  summary: ClaudeStreamSummary,
): Generator<MoiraiEvent> {
  summary.isError = data.is_error === true || data.subtype !== 'success';
  summary.output = data.structured_output ?? data.result ?? null;
  summary.usd = data.total_cost_usd;
  summary.usage = toUsage(data.usage);
  summary.sessionId = data.session_id ?? summary.sessionId;

  yield { type: EventType.NodeOutput, nodeId, output: summary.output };

  if (data.total_cost_usd !== undefined) {
    yield {
      type: EventType.NodeCost,
      nodeId,
      usd: data.total_cost_usd,
      usage: summary.usage ?? {},
    };
  }

  if (summary.isError) {
    yield {
      type: EventType.Error,
      nodeId,
      message: `claude finished with subtype "${data.subtype}"`,
    };
  }
}

function toUsage(usage?: { input_tokens?: number; output_tokens?: number }): Usage | undefined {
  if (usage === undefined) return undefined;

  return { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };
}
