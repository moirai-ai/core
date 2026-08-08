import { z } from 'zod';

import { EffortSchema } from './common.js';

/** A single agent definition from `.moirai/agents.yaml`. */
export const AgentDefinitionSchema = z.object({
  /** Referenced by agent and router nodes. */
  id: z.string(),
  /** The runtime adapter. Only the Claude CLI adapter exists for now. */
  adapter: z.literal('claude-cli'),
  /** Per-agent override of the resolved binary path. */
  binPath: z.string().nullable().default(null),
  defaults: z.object({
    model: z.string(),
    effort: EffortSchema,
  }),
  /** Built-in tools this agent can expose to a node. */
  builtinTools: z.array(z.string()).default([]),
});
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

/** The parsed `.moirai/agents.yaml` file. */
export const AgentsFileSchema = z.object({
  version: z.literal(1),
  agents: z.array(AgentDefinitionSchema),
});
export type AgentsFile = z.infer<typeof AgentsFileSchema>;
