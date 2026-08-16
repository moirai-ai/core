import { z } from 'zod';

export type AgentDefinition = z.infer<typeof AGENT_DEFINITION_SCHEMA>;

export type AgentsFile = z.infer<typeof AGENTS_FILE_SCHEMA>;

/** Reasoning effort level, mapped to the `claude --effort` flag. */
export enum Effort {
  Low = 'low',
  Medium = 'medium',
  High = 'high',
  XHigh = 'xhigh',
  Max = 'max',
}
export const EFFORT_SCHEMA = z.enum(Effort);

/** Permission mode, mapped to the `claude --permission-mode` flag. */
export enum PermissionMode {
  Default = 'default',
  AcceptEdits = 'acceptEdits',
  Plan = 'plan',
  Auto = 'auto',
  DontAsk = 'dontAsk',
  BypassPermissions = 'bypassPermissions',
}
export const PERMISSION_MODE_SCHEMA = z.enum(PermissionMode);

/** The runtime adapter an agent routes to. */
export enum Adapter {
  ClaudeCli = 'claude-cli',
}
export const ADAPTER_SCHEMA = z.enum(Adapter);

/** Model aliases accepted by the Claude CLI `--model` flag. */
export enum ClaudeModel {
  Best = 'best',
  Fable = 'fable',
  Sonnet = 'sonnet',
  Opus = 'opus',
  Haiku = 'haiku',
  SonnetLong = 'sonnet[1m]',
  OpusLong = 'opus[1m]',
  OpusPlan = 'opusplan',
}

/**
 * Capabilities are adapter-specific: an adapter defines which models, effort
 * levels, and permission modes its agents may use. An agent selects an adapter and
 * picks defaults from these; a node overrides within them.
 */
export const ADAPTER_CAPABILITIES = {
  [Adapter.ClaudeCli]: {
    models: ClaudeModel,
    efforts: Effort,
    permissionModes: PermissionMode,
  },
} as const;

/** Default agent id shipped in the starter registry; the registry is otherwise user-defined. */
export const DEFAULT_AGENT_ID = 'claude';

/** A single agent definition from `.moirai/agents.yaml`. */
export const AGENT_DEFINITION_SCHEMA = z.strictObject({
  /** Referenced by agent and router nodes. */
  id: z.string(),
  /** The runtime adapter. Only the Claude CLI adapter exists for now. */
  adapter: ADAPTER_SCHEMA,
  /** Per-agent override of the resolved binary path. */
  binPath: z.string().nullable().default(null),
  /** Per-agent defaults; each falls back to the workspace's `defaults` when left out. */
  defaults: z
    .strictObject({
      model: z.string().optional(),
      effort: EFFORT_SCHEMA.optional(),
    })
    .prefault({}),
  /** Built-in tools this agent can expose to a node. */
  builtinTools: z.array(z.string()).default([]),
});

/** The parsed `.moirai/agents.yaml` file. */
export const AGENTS_FILE_SCHEMA = z.strictObject({
  version: z.literal(1),
  agents: z.array(AGENT_DEFINITION_SCHEMA),
});
