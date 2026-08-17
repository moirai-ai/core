import { type Adapter, type Effort, type PermissionMode } from '../agents/model.js';
import { type JsonSchema, type SystemPrompt } from '../flows/model.js';
import { type JsonValue, type MoiraiEvent, type Usage } from '../runs/model.js';
import { type Spawner } from './process.js';

/** A resolved CLI executable and how it was found. */
export interface ResolvedBinary {
  path: string;
  source: BinarySource;
}

/** Injectable dependencies for binary resolution (primarily for testing). */
export interface ResolveBinaryOptions {
  /** Explicit binary path (from `config.claude.binPath`); takes precedence over autodetection. */
  binPathOverride?: string | null;
  homeDir?: string;
  pathEnv?: string;
  /** Windows executable extensions to try on `PATH`; defaults to `PATHEXT`. */
  pathExt?: string;
  /** The platform whose install layouts to look through; defaults to the running one. */
  platform?: NodeJS.Platform;
  fileExists?: (path: string) => boolean;
  listDir?: (path: string) => string[];
}

/** The models, efforts, and permission modes an adapter's CLI supports. */
export interface AdapterCapabilities {
  readonly models: Readonly<Record<string, string>>;
  readonly efforts: Readonly<Record<string, string>>;
  readonly permissionModes: Readonly<Record<string, string>>;
}

/** Which session the invocation runs in, and whether the CLI may keep it. */
export interface SessionRequest {
  mode: SessionMode;
  /** The session to continue; set only when the run has one for this node to pick up. */
  id?: string;
  /** Whether the CLI may persist the session — off when the workspace cannot resume runs. */
  persist: boolean;
}

/** Per-node execution limits passed through to the CLI. */
export interface InvocationGuards {
  maxBudgetUsd?: number;
  maxTurns?: number;
}

/**
 * A normalized request to run one agent node. The prompt is already templated and the tools
 * already resolved (built-in names plus `mcp__<server>__<tool>`); the adapter maps whatever
 * it supports onto its CLI.
 */
export interface InvocationRequest {
  prompt: string;
  permissionMode: PermissionMode;
  model?: string;
  effort?: Effort;
  thinking?: boolean;
  systemPrompt?: SystemPrompt;
  allowedTools?: string[];
  mcpConfig?: unknown;
  outputSchema?: JsonSchema;
  session?: SessionRequest;
  addDirs?: string[];
  guards?: InvocationGuards;
}

/** A concrete CLI invocation: the argument vector, extra env, and stdin. */
export interface InvocationSpec {
  argv: string[];
  env?: Record<string, string>;
  stdin?: string;
}

/** The outcome of one adapter run, produced when the event stream ends. */
export interface RunSummary {
  sessionId?: string;
  output?: JsonValue;
  usd?: number;
  usage?: Usage;
  isError: boolean;
}

/** Options for {@link CliAdapter.run}: binary resolution, an injectable spawner, cancellation. */
export interface RunOptions {
  resolve?: ResolveBinaryOptions;
  spawn?: Spawner;
  signal?: AbortSignal;
}

/**
 * Drives one CLI tool. Claude is the first and only implementation for now; new CLIs are
 * added by implementing this contract and registering it. The engine routes a node to its
 * agent's adapter, which resolves the binary, builds the invocation, and parses streamed
 * output into events.
 */
export interface CliAdapter {
  readonly id: Adapter;
  readonly capabilities: AdapterCapabilities;
  resolveBinary(options?: ResolveBinaryOptions): ResolvedBinary;
  buildInvocation(request: InvocationRequest): InvocationSpec;
  /** Run one node: resolve the binary, spawn it, and stream node events plus a summary. */
  run(
    nodeId: string,
    request: InvocationRequest,
    options?: RunOptions,
  ): AsyncGenerator<MoiraiEvent, RunSummary>;
}

/** How a resolved binary was located. */
export enum BinarySource {
  Override = 'override',
  Bundle = 'bundle',
  Path = 'path',
}

/** Whether an invocation starts a fresh adapter session or continues an earlier one. */
export enum SessionMode {
  Fresh = 'fresh',
  Resume = 'resume',
}
