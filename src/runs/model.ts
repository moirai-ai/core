import { z } from 'zod';

/** Any value that can appear in run-state or a node output. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Token usage reported by the CLI for one node run. */
export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  [key: string]: number | undefined;
}

/** Aggregate totals for a finished run. */
export interface RunTotals {
  usd: number;
  ms: number;
  nodes: number;
}

/**
 * Events emitted by the engine. Consumed identically by the CLI and, via the
 * JSON-RPC transport, by the VS Code extension; also appended to `events.jsonl`.
 */
export type MoiraiEvent =
  | { type: EventType.RunStarted; runId: string; flowId: string }
  | { type: EventType.NodeStateChanged; nodeId: string; state: NodeState; iteration: number }
  | { type: EventType.NodeToken; nodeId: string; text: string }
  | { type: EventType.NodeToolUse; nodeId: string; tool: string; input: JsonValue }
  | { type: EventType.NodeToolResult; nodeId: string; tool: string; output: JsonValue }
  | { type: EventType.NodeThinking; nodeId: string; text: string }
  | { type: EventType.NodeOutput; nodeId: string; output: JsonValue }
  | { type: EventType.NodeCost; nodeId: string; usd: number; usage: Usage }
  | { type: EventType.NodeSession; nodeId: string; sessionId: string }
  | {
      type: EventType.NodeQuestion;
      nodeId: string;
      prompt: string;
      options?: string[];
      allowFreeform: boolean;
    }
  | { type: EventType.NodeApprovalRequest; nodeId: string; message: string; output: JsonValue }
  | { type: EventType.RunPaused; nodeId?: string; reason: string }
  | { type: EventType.RunResumed; nodeId?: string; reason: string }
  | { type: EventType.RunFinished; status: RunStatus; totals: RunTotals }
  | { type: EventType.Error; nodeId?: string; message: string; cause?: string };

/** Validates and narrows an unknown (JSON-parsed) value to {@link JsonValue}. */
export const JSON_VALUE_SCHEMA: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JSON_VALUE_SCHEMA),
    z.record(z.string(), JSON_VALUE_SCHEMA),
  ]),
);

/** Lifecycle state of a single node within a run. */
export enum NodeState {
  Pending = 'pending',
  Ready = 'ready',
  Running = 'running',
  AwaitingInput = 'awaitingInput',
  AwaitingApproval = 'awaitingApproval',
  Succeeded = 'succeeded',
  Failed = 'failed',
  Skipped = 'skipped',
  Canceled = 'canceled',
}

/**
 * Whether an edge delivered a run token or a skip token to its target. Part of a run's persisted
 * state: the signals a run collected are what its wait-all joins and loop re-arms are rebuilt from.
 */
export enum EdgeSignal {
  Fire = 'fire',
  Skip = 'skip',
}

/** Terminal status of a finished run. */
export enum RunStatus {
  Succeeded = 'succeeded',
  Failed = 'failed',
  Canceled = 'canceled',
}

/** Discriminates the events emitted by the engine. */
export enum EventType {
  RunStarted = 'run.started',
  NodeStateChanged = 'node.state',
  NodeToken = 'node.token',
  NodeToolUse = 'node.toolUse',
  NodeToolResult = 'node.toolResult',
  NodeThinking = 'node.thinking',
  NodeOutput = 'node.output',
  NodeCost = 'node.cost',
  NodeSession = 'node.session',
  NodeQuestion = 'node.question',
  NodeApprovalRequest = 'node.approvalRequest',
  RunPaused = 'run.paused',
  RunResumed = 'run.resumed',
  RunFinished = 'run.finished',
  Error = 'error',
}
