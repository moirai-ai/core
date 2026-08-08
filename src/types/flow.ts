import { z } from 'zod';

import { FlowNodeSchema } from './node.js';

/** A connection between two nodes. */
export const EdgeSchema = z
  .object({
    id: z.string(),
    from: z.string(),
    to: z.string(),
    kind: z.enum(['always', 'conditional']),
    /** Sandboxed JS expression over run-state; required when `kind` is `conditional`. */
    when: z.string().optional(),
    label: z.string().optional(),
  })
  .superRefine((edge, ctx) => {
    if (edge.kind === 'conditional' && edge.when === undefined) {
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
export const FlowSchema = z.object({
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
