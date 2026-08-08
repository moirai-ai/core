import { type Effort, type JsonSchema } from './common.js';

/** Discriminates the four node kinds. */
export type NodeType = 'agent' | 'script' | 'router' | 'userInput';

/** A post-node approval gate. */
export interface NodeApproval {
  required: boolean;
  message?: string;
  /** `stop` halts the run; any other value is an edge id to follow on rejection. */
  onReject: 'stop' | (string & {});
}

/** Optional per-node execution limits. */
export interface NodeGuards {
  timeoutMs?: number;
  maxIterations?: number;
  maxBudgetUsd?: number;
  maxTurns?: number;
}

/** Fields shared by every node type. */
export interface BaseNode {
  id: string;
  type: NodeType;
  name: string;
  description?: string;
  /** JSON Schema for the node's structured output; the inter-node contract. */
  outputSchema: JsonSchema;
  approval?: NodeApproval;
  guards?: NodeGuards;
}

/** How a node's system prompt is applied. */
export interface SystemPrompt {
  mode: 'append' | 'replace';
  text: string;
}

/** An LLM-backed node executed through the agent's CLI. */
export interface AgentNode extends BaseNode {
  type: 'agent';
  agent: string;
  model?: string;
  effort?: Effort;
  thinking?: boolean;
  systemPrompt?: SystemPrompt;
  /** Ids of tools to attach; must be a subset of the agent's available tools. */
  tools?: string[];
  prompt: string;
  session?: 'fresh' | 'resume';
  interaction?: { clarify?: boolean };
}

/** A deterministic node that runs an external script (no LLM). */
export interface ScriptNode extends BaseNode {
  type: 'script';
  command: string;
  args?: string[];
  cwd?: string;
  /** Templated value serialized to the script's stdin as JSON. */
  input?: string;
}

/** An LLM-backed node that chooses the next node(s) to run. */
export interface RouterNode extends BaseNode {
  type: 'router';
  agent: string;
  prompt: string;
  /** Candidate successor node ids the router may choose from. */
  candidates: string[];
}

/** A node that collects input directly from the user. */
export interface UserInputNode extends BaseNode {
  type: 'userInput';
  prompt: string;
  options?: string[];
  allowFreeform?: boolean;
}

export type FlowNode = AgentNode | ScriptNode | RouterNode | UserInputNode;
