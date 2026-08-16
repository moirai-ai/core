import { type AgentDefinition } from '../agents/model.js';
import { resolveAgentId } from '../agents/resolve.js';
import { type MoiraiConfig } from '../config/model.js';
import { MoiraiError } from '../error.js';
import { type AgentNode, type NodeGuards, type RouterNode } from '../flows/model.js';
import {
  type InvocationGuards,
  type InvocationRequest,
  SessionMode,
  type SessionRequest,
} from '../runner/adapter.js';
import { renderTemplate, type TemplateContext } from '../templating/render.js';
import {
  McpTransport,
  type McpServerConfig,
  resolveAttachedTools,
  type ToolDefinition,
} from '../tools/index.js';

/** How to launch the `moirai-ask` MCP bridge for a node with `interaction.clarify`. */
export interface ClarifyLaunch {
  /** The unix socket the bridge server (`moirai-ask`) connects back to, via `MOIRAI_IPC`. */
  socketPath: string;
  command: string;
  args: readonly string[];
}

/** Everything the caller needs to turn a node into an invocation: registries, config, run-state. */
export interface InvocationBuildContext {
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
  config: MoiraiConfig;
  /** Run-state the node's prompt is templated against. */
  template: TemplateContext;
  /** The session this node is to continue, when the run has one for it to pick up. */
  sessionId?: string;
  /** Workspace directories exposed to the CLI via `--add-dir`. */
  addDirs?: readonly string[];
  /** When set, `interaction.clarify` nodes get the `moirai-ask` bridge injected. */
  clarify?: ClarifyLaunch;
}

/** Thrown when a node cannot be turned into a runnable invocation (e.g. its agent is undefined). */
export class InvocationError extends MoiraiError {}

/** The MCP server name and tool the clarify bridge exposes. */
const CLARIFY_SERVER = 'moirai';
const CLARIFY_TOOL = `mcp__${CLARIFY_SERVER}__ask_user`;

/**
 * Assemble the {@link InvocationRequest} for an agent node: template its prompt against run-state,
 * resolve its attached tools into `allowedTools` plus an `mcpConfig`, and fold in the model and
 * effort (node override, then agent default), permission mode, system prompt, session, and guards.
 * Throws an {@link InvocationError} when the node references an undefined agent.
 */
export function buildInvocationRequest(
  node: AgentNode,
  context: InvocationBuildContext,
): InvocationRequest {
  const agentId = resolveAgentId(node, context.config);
  const agent = context.agents.get(agentId);

  if (agent === undefined) {
    throw new InvocationError(`Node "${node.id}" references undefined agent "${agentId}".`);
  }

  const attached = resolveAttachedTools(node.tools ?? [], agent, context.tools);
  const allowedTools = [...attached.allowedTools];
  const mcpServers: Record<string, McpServerConfig> = { ...attached.mcpConfig?.mcpServers };

  if (node.interaction?.clarify === true && context.clarify !== undefined) {
    allowedTools.push(CLARIFY_TOOL);
    mcpServers[CLARIFY_SERVER] = {
      type: McpTransport.Stdio,
      command: context.clarify.command,
      args: context.clarify.args,
      env: { MOIRAI_IPC: context.clarify.socketPath, MOIRAI_NODE: node.id },
    };
  }

  const request: InvocationRequest = {
    prompt: renderTemplate(node.prompt, context.template),
    permissionMode: context.config.claude.permissionMode,
    model: node.model ?? agent.defaults.model ?? context.config.defaults.model,
    effort: node.effort ?? agent.defaults.effort ?? context.config.defaults.effort,
    outputSchema: node.outputSchema,
  };

  if (node.thinking !== undefined) request.thinking = node.thinking;

  if (node.systemPrompt !== undefined) request.systemPrompt = node.systemPrompt;

  if (allowedTools.length > 0) request.allowedTools = allowedTools;

  if (Object.keys(mcpServers).length > 0) request.mcpConfig = { mcpServers };

  request.session = toSessionRequest(context);

  const guards = toInvocationGuards(node.guards);

  if (guards !== undefined) request.guards = guards;

  if (context.addDirs !== undefined && context.addDirs.length > 0) {
    request.addDirs = [...context.addDirs];
  }

  return request;
}

/**
 * Assemble the {@link InvocationRequest} for a router node — an agent invocation whose output is
 * constrained by the node's `outputSchema` to a choice of successors. Templates the prompt, takes
 * model and effort from the agent defaults (a router has no per-node overrides or tools), and
 * carries the permission mode and CLI-enforced guards. Throws on an undefined agent.
 */
export function buildRouterInvocationRequest(
  node: RouterNode,
  context: InvocationBuildContext,
): InvocationRequest {
  const agentId = resolveAgentId(node, context.config);
  const agent = context.agents.get(agentId);

  if (agent === undefined) {
    throw new InvocationError(`Node "${node.id}" references undefined agent "${agentId}".`);
  }

  const request: InvocationRequest = {
    prompt: renderTemplate(node.prompt, context.template),
    permissionMode: context.config.claude.permissionMode,
    model: agent.defaults.model ?? context.config.defaults.model,
    effort: agent.defaults.effort ?? context.config.defaults.effort,
    outputSchema: node.outputSchema,
    session: toSessionRequest(context),
  };

  const guards = toInvocationGuards(node.guards);

  if (guards !== undefined) request.guards = guards;

  if (context.addDirs !== undefined && context.addDirs.length > 0) {
    request.addDirs = [...context.addDirs];
  }

  return request;
}

/**
 * The session an invocation runs in: it continues the one the run handed over — an interrupted
 * node's own session, or the last one of a node that asks to keep its context — and starts fresh
 * otherwise. Sessions are persisted unless the workspace has resuming turned off, since a session
 * that was never kept cannot be re-entered.
 */
function toSessionRequest(context: InvocationBuildContext): SessionRequest {
  const session: SessionRequest = {
    mode: context.sessionId === undefined ? SessionMode.Fresh : SessionMode.Resume,
    persist: context.config.resume.enabled,
  };

  if (context.sessionId !== undefined) session.id = context.sessionId;

  return session;
}

/** Narrow node guards to the subset the CLI enforces per run; returns undefined when none apply. */
function toInvocationGuards(guards?: NodeGuards): InvocationGuards | undefined {
  if (guards === undefined) return undefined;

  const result: InvocationGuards = {};

  if (guards.maxBudgetUsd !== undefined) result.maxBudgetUsd = guards.maxBudgetUsd;

  if (guards.maxTurns !== undefined) result.maxTurns = guards.maxTurns;

  if (result.maxBudgetUsd === undefined && result.maxTurns === undefined) return undefined;

  return result;
}
