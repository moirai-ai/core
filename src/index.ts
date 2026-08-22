/**
 * The public surface of the engine. Everything reachable from here is contract: the way a host
 * loads a workspace, runs a flow, follows what happens, and plugs its own adapter or store in.
 * Everything else — the scheduler's collaborators, run-state, the condition evaluator, templating,
 * and the small shared utilities — is internal, and free to change without a breaking release.
 */

export { MoiraiError } from './error.js';

/* Workspace: the way in. */
export {
  type CreateRunOptions,
  type FlowSummary,
  type InitResult,
  type LoadWorkspaceOptions,
  type ResumeRunOptions,
  type RunOverrides,
  Workspace,
} from './workspace/workspace.js';
export { MOIRAI_DIR, MOIRAI_HOME_ENV, type UserDirOptions } from './workspace/layout.js';
export { WorkspaceError } from './workspace/workspace-error.js';

/* Runs: driving one execution, and everything it reports. */
export { Run } from './scheduler/run.js';
export { type ExecutionContext, type RunResult } from './scheduler/context.js';
export { ExecutionError } from './scheduler/execution-error.js';
export { FlowGraph } from './scheduler/graph.js';
export { GraphError } from './scheduler/graph-error.js';
export { InvocationError, type ClarifyLaunch } from './scheduler/caller.js';
export {
  type ApprovalDecision,
  type ApprovalRequest,
  type ClarifyBridge,
  type ClarifyQuestion,
  type PendingPause,
  type PendingQuestion,
  type RunControl,
} from './scheduler/control.js';

/* Events and run vocabulary. */
export {
  EdgeSignal,
  EventType,
  type JsonValue,
  type MoiraiEvent,
  NodeState,
  RunStatus,
  type RunTotals,
  type Usage,
} from './runs/model.js';

/* Flows: the graph a run walks. */
export {
  type AgentNode,
  ApprovalReject,
  type Edge,
  EdgeKind,
  type Flow,
  type FlowIssue,
  FlowIssueCode,
  type FlowNode,
  type FlowSettings,
  type JsonSchema,
  type NodeApproval,
  type NodeGuards,
  NodeType,
  type RouterNode,
  type ScriptNode,
  type SystemPrompt,
  SystemPromptMode,
  type UserInputNode,
} from './flows/model.js';
export { parseFlow } from './flows/parse.js';

/* Configuration and registries. */
export { type EnvConfig, EnvSource, type MoiraiConfig, type VarValue } from './config/model.js';
export { parseConfig } from './config/parse.js';
export { ConfigError } from './config/errors.js';
export {
  ADAPTER_CAPABILITIES,
  Adapter,
  type AgentDefinition,
  type AgentsFile,
  ClaudeModel,
  DEFAULT_AGENT_ID,
  Effort,
  PermissionMode,
} from './agents/model.js';
export { parseAgents } from './agents/parse.js';
export {
  type McpServerSpec,
  McpTransport,
  type ToolDefinition,
  ToolKind,
  type ToolsFile,
} from './tools/model.js';
export { parseTools } from './tools/parse.js';
export { ToolAttachmentError } from './tools/errors.js';

/* History: where a run is recorded, and what it is picked back up from. */
export { FileRunStore, type RunHistoryLocation } from './history/file-store.js';
export { type RunStore } from './history/store.js';
export { type NodeSnapshot, type PauseSnapshot, type RunSnapshot } from './history/model.js';
export { HistoryError } from './history/history-error.js';

/* Human-in-the-loop transport. */
export { SocketClarifyBridge } from './clarify/socket-bridge.js';
export { AskClient, type AskRequest } from './clarify/ask-client.js';

/* Adapters: what a new CLI implements, and what drives the ones that exist. */
export {
  type AdapterCapabilities,
  BinarySource,
  type CliAdapter,
  type InvocationGuards,
  type InvocationRequest,
  type InvocationSpec,
  type ResolveBinaryOptions,
  type ResolvedBinary,
  type RunOptions,
  type RunSummary,
  SessionMode,
  type SessionRequest,
} from './runner/adapter.js';
export { getAdapter } from './runner/registry.js';
export { ClaudeCliAdapter, claudeAdapter } from './runner/adapters/claude.js';
export {
  ProcessError,
  type ProcessExit,
  type RunProcessOptions,
  type SpawnRequest,
  type SpawnedProcess,
  type Spawner,
  runProcess,
} from './runner/process.js';
export { ClaudeBinaryError } from './runner/errors.js';

/* Errors raised while reading or evaluating what the user wrote. */
export { ConditionError } from './routing/errors.js';
export { TemplateError } from './templating/errors.js';
export { ValidationError } from './utils/errors.js';
