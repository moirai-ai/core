import { z } from 'zod';

import { EFFORT_SCHEMA } from '../agents/model.js';

/** A JSON Schema document, kept structurally loose at the type level. */
export type JsonSchema = Record<string, unknown>;

/** One problem found in a flow, addressed to the node or edge that carries it. */
export interface FlowIssue {
  code: FlowIssueCode;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export type NodeApproval = z.infer<typeof NODE_APPROVAL_SCHEMA>;

export type NodeGuards = z.infer<typeof NODE_GUARDS_SCHEMA>;

export type SystemPrompt = z.infer<typeof SYSTEM_PROMPT_SCHEMA>;

export type AgentNode = z.infer<typeof AGENT_NODE_SCHEMA>;

export type ScriptNode = z.infer<typeof SCRIPT_NODE_SCHEMA>;

export type RouterNode = z.infer<typeof ROUTER_NODE_SCHEMA>;

export type UserInputNode = z.infer<typeof USER_INPUT_NODE_SCHEMA>;

export type FlowNode = z.infer<typeof FLOW_NODE_SCHEMA>;

export type Edge = z.infer<typeof EDGE_SCHEMA>;

export type FlowSettings = z.infer<typeof FLOW_SETTINGS_SCHEMA>;

export type Flow = z.infer<typeof FLOW_SCHEMA>;

/** A JSON-Schema-shaped value (structure validated where it is used). */
export const JSON_SCHEMA_SCHEMA = z.record(z.string(), z.unknown());

/** Discriminates the four node kinds. */
export enum NodeType {
  Agent = 'agent',
  Script = 'script',
  Router = 'router',
  UserInput = 'userInput',
}

/** How a node's system prompt is applied. */
export enum SystemPromptMode {
  Append = 'append',
  Replace = 'replace',
}

/** Whether an edge is always taken or gated by a condition. */
export enum EdgeKind {
  Always = 'always',
  Conditional = 'conditional',
}

/** What kind of problem a flow has, so an editor can style and group its findings. */
export enum FlowIssueCode {
  NoEntry = 'noEntry',
  UnknownEntry = 'unknownEntry',
  DuplicateNodeId = 'duplicateNodeId',
  DuplicateEdgeId = 'duplicateEdgeId',
  UnknownEdgeSource = 'unknownEdgeSource',
  UnknownEdgeTarget = 'unknownEdgeTarget',
  UnknownAgent = 'unknownAgent',
  UnknownTool = 'unknownTool',
  IncompatibleTool = 'incompatibleTool',
  UnknownCandidate = 'unknownCandidate',
  UnreachableCandidate = 'unreachableCandidate',
  UnknownRejectEdge = 'unknownRejectEdge',
  UnknownReferenceSource = 'unknownReferenceSource',
  UnknownReferenceNode = 'unknownReferenceNode',
  UnknownReferenceVariable = 'unknownReferenceVariable',
}

/** The built-in action a rejected approval can take (otherwise an edge id). */
export enum ApprovalReject {
  Stop = 'stop',
}

/** A post-node approval gate. */
export const NODE_APPROVAL_SCHEMA = z.strictObject({
  required: z.boolean(),
  message: z.string().optional(),
  /** `stop` halts the run; any other value is an edge id to follow on rejection. */
  onReject: z.string().default(ApprovalReject.Stop),
});

/** Optional per-node execution limits. */
export const NODE_GUARDS_SCHEMA = z.strictObject({
  timeoutMs: z.number().optional(),
  maxIterations: z.number().optional(),
  maxBudgetUsd: z.number().optional(),
  maxTurns: z.number().optional(),
});

/** How a node's system prompt is applied. */
export const SYSTEM_PROMPT_SCHEMA = z.strictObject({
  mode: z.enum(SystemPromptMode),
  text: z.string(),
});

/** Fields shared by every node type. */
const baseNodeShape = {
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  /** JSON Schema for the node's structured output; the inter-node contract. */
  outputSchema: JSON_SCHEMA_SCHEMA,
  approval: NODE_APPROVAL_SCHEMA.optional(),
  guards: NODE_GUARDS_SCHEMA.optional(),
};

/** An LLM-backed node executed through the agent's CLI. */
export const AGENT_NODE_SCHEMA = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.Agent),
  /** Agent registry id; falls back to the workspace's `defaults.agent` when left out. */
  agent: z.string().optional(),
  model: z.string().optional(),
  effort: EFFORT_SCHEMA.optional(),
  thinking: z.boolean().optional(),
  systemPrompt: SYSTEM_PROMPT_SCHEMA.optional(),
  /** Ids of tools to attach; must be a subset of the agent's available tools. */
  tools: z.array(z.string()).optional(),
  prompt: z.string(),
  /**
   * Whether the node keeps its context between iterations. Off, so a node reached again — by a
   * loop, or by a fresh signal — starts with a clean context rather than reading its own past runs.
   */
  keepContext: z.boolean().default(false),
  interaction: z.strictObject({ clarify: z.boolean().optional() }).optional(),
});

/** A deterministic node that runs an external script (no LLM). */
export const SCRIPT_NODE_SCHEMA = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.Script),
  command: z.string(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  /** Templated value serialized to the script's stdin as JSON. */
  input: z.string().optional(),
});

/** An LLM-backed node that chooses the next node(s) to run. */
export const ROUTER_NODE_SCHEMA = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.Router),
  /** Agent registry id; falls back to the workspace's `defaults.agent` when left out. */
  agent: z.string().optional(),
  prompt: z.string(),
  /** Candidate successor node ids the router may choose from. */
  candidates: z.array(z.string()),
});

/** A node that collects input directly from the user. */
export const USER_INPUT_NODE_SCHEMA = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.UserInput),
  prompt: z.string(),
  options: z.array(z.string()).optional(),
  allowFreeform: z.boolean().optional(),
});

export const FLOW_NODE_SCHEMA = z.discriminatedUnion('type', [
  AGENT_NODE_SCHEMA,
  SCRIPT_NODE_SCHEMA,
  ROUTER_NODE_SCHEMA,
  USER_INPUT_NODE_SCHEMA,
]);

/** A connection between two nodes. */
export const EDGE_SCHEMA = z
  .strictObject({
    id: z.string(),
    from: z.string(),
    to: z.string(),
    kind: z.enum(EdgeKind),
    /** Sandboxed JS expression over run-state; required when `kind` is `conditional`. */
    when: z.string().optional(),
    label: z.string().optional(),
  })
  .superRefine((edge, ctx) => {
    if (edge.kind === EdgeKind.Conditional && edge.when === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['when'],
        message: 'when is required for conditional edges',
      });
    }
  });

/** Flow-wide settings. */
export const FLOW_SETTINGS_SCHEMA = z
  .strictObject({
    /** Global loop guard shared by all nodes unless overridden per node. */
    maxIterations: z.number().default(25),
    budgetUsd: z.number().nullable().optional(),
  })
  .prefault({});

/** A workflow graph, read from `.moirai/flows/<flow>.yaml`. */
export const FLOW_SCHEMA = z.strictObject({
  version: z.literal(1),
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  /** One or more start nodes. */
  entry: z.array(z.string()),
  settings: FLOW_SETTINGS_SCHEMA,
  nodes: z.array(FLOW_NODE_SCHEMA),
  edges: z.array(EDGE_SCHEMA).default([]),
});
