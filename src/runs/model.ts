/** Any value that can appear in run-state or a node output. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Lifecycle state of a single node within a run. */
export type NodeState =
  | 'pending'
  | 'ready'
  | 'running'
  | 'awaitingInput'
  | 'awaitingApproval'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'canceled';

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
  | { type: 'run.started'; runId: string; flowId: string }
  | { type: 'node.state'; nodeId: string; state: NodeState; iteration: number }
  | { type: 'node.token'; nodeId: string; text: string }
  | { type: 'node.toolUse'; nodeId: string; tool: string; input: JsonValue }
  | { type: 'node.toolResult'; nodeId: string; tool: string; output: JsonValue }
  | { type: 'node.thinking'; nodeId: string; text: string }
  | { type: 'node.output'; nodeId: string; output: JsonValue }
  | { type: 'node.cost'; nodeId: string; usd: number; usage: Usage }
  | {
      type: 'node.question';
      nodeId: string;
      prompt: string;
      options?: string[];
      allowFreeform: boolean;
    }
  | { type: 'node.approvalRequest'; nodeId: string; message: string; output: JsonValue }
  | { type: 'run.paused'; reason: string }
  | { type: 'run.resumed'; reason: string }
  | { type: 'run.finished'; status: 'succeeded' | 'failed' | 'canceled'; totals: RunTotals }
  | { type: 'error'; nodeId?: string; message: string; cause?: string };
