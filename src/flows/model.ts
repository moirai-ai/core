import { z } from 'zod';

import { EffortSchema } from '../agents/model.js';

/** A JSON Schema document, kept structurally loose at the type level. */
export type JsonSchema = Record<string, unknown>;

/** A JSON-Schema-shaped value (structure validated where it is used). */
export const JsonSchemaSchema = z.record(z.string(), z.unknown());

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

/** Whether an agent node starts a fresh session or resumes its previous one. */
export enum SessionMode {
  Fresh = 'fresh',
  Resume = 'resume',
}

/** Whether an edge is always taken or gated by a condition. */
export enum EdgeKind {
  Always = 'always',
  Conditional = 'conditional',
}

/** The built-in action a rejected approval can take (otherwise an edge id). */
export enum ApprovalReject {
  Stop = 'stop',
}

/** A post-node approval gate. */
export const NodeApprovalSchema = z.strictObject({
  required: z.boolean(),
  message: z.string().optional(),
  /** `stop` halts the run; any other value is an edge id to follow on rejection. */
  onReject: z.string().default(ApprovalReject.Stop),
});
export type NodeApproval = z.infer<typeof NodeApprovalSchema>;

/** Optional per-node execution limits. */
export const NodeGuardsSchema = z.strictObject({
  timeoutMs: z.number().optional(),
  maxIterations: z.number().optional(),
  maxBudgetUsd: z.number().optional(),
  maxTurns: z.number().optional(),
});
export type NodeGuards = z.infer<typeof NodeGuardsSchema>;

/** How a node's system prompt is applied. */
export const SystemPromptSchema = z.strictObject({
  mode: z.enum(SystemPromptMode),
  text: z.string(),
});
export type SystemPrompt = z.infer<typeof SystemPromptSchema>;

/** Fields shared by every node type. */
const baseNodeShape = {
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  /** JSON Schema for the node's structured output; the inter-node contract. */
  outputSchema: JsonSchemaSchema,
  approval: NodeApprovalSchema.optional(),
  guards: NodeGuardsSchema.optional(),
};

/** An LLM-backed node executed through the agent's CLI. */
export const AgentNodeSchema = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.Agent),
  agent: z.string(),
  model: z.string().optional(),
  effort: EffortSchema.optional(),
  thinking: z.boolean().optional(),
  systemPrompt: SystemPromptSchema.optional(),
  /** Ids of tools to attach; must be a subset of the agent's available tools. */
  tools: z.array(z.string()).optional(),
  prompt: z.string(),
  session: z.enum(SessionMode).optional(),
  interaction: z.strictObject({ clarify: z.boolean().optional() }).optional(),
});
export type AgentNode = z.infer<typeof AgentNodeSchema>;

/** A deterministic node that runs an external script (no LLM). */
export const ScriptNodeSchema = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.Script),
  command: z.string(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  /** Templated value serialized to the script's stdin as JSON. */
  input: z.string().optional(),
});
export type ScriptNode = z.infer<typeof ScriptNodeSchema>;

/** An LLM-backed node that chooses the next node(s) to run. */
export const RouterNodeSchema = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.Router),
  agent: z.string(),
  prompt: z.string(),
  /** Candidate successor node ids the router may choose from. */
  candidates: z.array(z.string()),
});
export type RouterNode = z.infer<typeof RouterNodeSchema>;

/** A node that collects input directly from the user. */
export const UserInputNodeSchema = z.strictObject({
  ...baseNodeShape,
  type: z.literal(NodeType.UserInput),
  prompt: z.string(),
  options: z.array(z.string()).optional(),
  allowFreeform: z.boolean().optional(),
});
export type UserInputNode = z.infer<typeof UserInputNodeSchema>;

export const FlowNodeSchema = z.discriminatedUnion('type', [
  AgentNodeSchema,
  ScriptNodeSchema,
  RouterNodeSchema,
  UserInputNodeSchema,
]);
export type FlowNode = z.infer<typeof FlowNodeSchema>;

/** A connection between two nodes. */
export const EdgeSchema = z
  .object({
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
export type Edge = z.infer<typeof EdgeSchema>;

/** Flow-wide settings. */
export const FlowSettingsSchema = z
  .object({
    /** Global loop guard shared by all nodes unless overridden per node. */
    maxIterations: z.number().default(25),
    budgetUsd: z.number().nullable().optional(),
  })
  .prefault({});
export type FlowSettings = z.infer<typeof FlowSettingsSchema>;

/** A workflow graph, read from `.moirai/flows/<flow>.yaml`. */
export const FlowSchema = z.strictObject({
  version: z.literal(1),
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  /** One or more start nodes. */
  entry: z.array(z.string()),
  settings: FlowSettingsSchema,
  nodes: z.array(FlowNodeSchema),
  edges: z.array(EdgeSchema).default([]),
});
export type Flow = z.infer<typeof FlowSchema>;
