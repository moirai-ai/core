import { type Adapter, type AgentDefinition } from '../agents/model.js';
import { type MoiraiConfig, type VarValue } from '../config/model.js';
import { type Flow } from '../flows/model.js';
import { type RunSnapshot } from '../history/model.js';
import { type RunStore } from '../history/store.js';
import { type CliAdapter } from '../runner/adapter.js';
import { type Spawner } from '../runner/process.js';
import { type JsonValue, type RunStatus, type RunTotals } from '../runs/model.js';
import { type ToolDefinition } from '../tools/model.js';
import { type ClarifyLaunch } from './caller.js';
import { type ClarifyBridge, type RunControl } from './control.js';

/** Everything needed to execute one flow: the graph, registries, run input, and injectable IO. */
export interface ExecutionContext {
  flow: Flow;
  config: MoiraiConfig;
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
  runId: string;
  input?: JsonValue;
  vars?: Record<string, VarValue>;
  /** A checkpoint to pick the run up from, instead of starting it at its entry nodes. */
  snapshot?: RunSnapshot;
  /**
   * Opens where the run's events and checkpoints are recorded; without it the run keeps no history.
   * Opened when the run starts and closed when it ends, so a run that is never started — or one
   * whose flow turns out to be unrunnable — holds no file open.
   */
  openStore?: () => Promise<RunStore>;
  addDirs?: readonly string[];
  getAdapter?: (id: Adapter) => CliAdapter;
  control?: RunControl;
  clarify?: ClarifyBridge;
  clarifyLaunch?: ClarifyLaunch;
  spawn?: Spawner;
  signal?: AbortSignal;
  now?: () => number;
}

/** The terminal outcome of a run: its status, aggregate totals, and every node's output. */
export interface RunResult {
  status: RunStatus;
  totals: RunTotals;
  outputs: Record<string, JsonValue>;
}
