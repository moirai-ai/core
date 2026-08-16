import { z } from 'zod';

import { VAR_VALUE_SCHEMA } from '../config/model.js';
import { EdgeSignal, JSON_VALUE_SCHEMA, NodeState } from '../runs/model.js';

export type NodeSnapshot = z.infer<typeof NODE_SNAPSHOT_SCHEMA>;

export type PauseSnapshot = z.infer<typeof PAUSE_SNAPSHOT_SCHEMA>;

export type SnapshotTotals = z.infer<typeof SNAPSHOT_TOTALS_SCHEMA>;

export type RunSnapshot = z.infer<typeof RUN_SNAPSHOT_SCHEMA>;

/** The layout version of a checkpoint; a snapshot written by another version is not resumable. */
export const SNAPSHOT_VERSION = 1;

/** What one node contributes to a checkpoint: where it got to, and in which session. */
export const NODE_SNAPSHOT_SCHEMA = z.strictObject({
  state: z.enum(NodeState),
  iteration: z.number().int().nonnegative(),
  output: JSON_VALUE_SCHEMA.optional(),
  answer: JSON_VALUE_SCHEMA.optional(),
  /** The session the node was running in; present only while it has not finished. */
  activeSessionId: z.string().optional(),
  /** The session of the node's last finished run, which `session: resume` continues. */
  lastSessionId: z.string().optional(),
});

/** A pause that was in force when the checkpoint was written; no node means the whole run. */
export const PAUSE_SNAPSHOT_SCHEMA = z.strictObject({
  nodeId: z.string().optional(),
  reason: z.string(),
});

/** What a run has spent so far, carried across a resume. */
export const SNAPSHOT_TOTALS_SCHEMA = z.strictObject({
  usd: z.number(),
  ms: z.number(),
  nodes: z.number().int().nonnegative(),
});

/**
 * A run checkpointed mid-flight — everything needed to pick it up where it stopped. Beyond the
 * per-node state it carries the edge signals, since those are what wait-all joins and loop re-arms
 * are rebuilt from, and the sessions the run created, which a run teardown has to clean up.
 */
export const RUN_SNAPSHOT_SCHEMA = z.strictObject({
  version: z.literal(SNAPSHOT_VERSION),
  runId: z.string(),
  flowId: z.string(),
  vars: z.record(z.string(), VAR_VALUE_SCHEMA),
  input: JSON_VALUE_SCHEMA.optional(),
  nodes: z.record(z.string(), NODE_SNAPSHOT_SCHEMA),
  signals: z.record(z.string(), z.enum(EdgeSignal)),
  pauses: z.array(PAUSE_SNAPSHOT_SCHEMA),
  sessions: z.array(z.string()),
  totals: SNAPSHOT_TOTALS_SCHEMA,
});
