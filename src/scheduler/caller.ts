import { type AgentDefinition } from '../agents/model.js';
import { type MoiraiConfig } from '../config/model.js';
import { MoiraiError } from '../error.js';
import { type AgentNode, type NodeGuards, type RouterNode } from '../flows/model.js';
import { type InvocationGuards, type InvocationRequest } from '../runner/adapter.js';
import { renderTemplate, type TemplateContext } from '../templating/render.js';
import { resolveAttachedTools, type ToolDefinition } from '../tools/index.js';

/** Thrown when a node cannot be turned into a runnable invocation (e.g. its agent is undefined). */
export class InvocationError extends MoiraiError {}

/** Everything the caller needs to turn a node into an invocation: registries, config, run-state. */
export interface InvocationBuildContext {
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
  config: MoiraiConfig;
  /** Run-state the node's prompt is templated against. */
  template: TemplateContext;
  /** Workspace directories exposed to the CLI via `--add-dir`. */
  addDirs?: readonly string[];
}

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
  const agent = context.agents.get(node.agent);

  if (agent === undefined) {
    throw new InvocationError(`Node "${node.id}" references undefined agent "${node.agent}".`);
  }

  const attached = resolveAttachedTools(node.tools ?? [], agent, context.tools);

  const request: InvocationRequest = {
    prompt: renderTemplate(node.prompt, context.template),
    permissionMode: context.config.claude.permissionMode,
    model: node.model ?? agent.defaults.model,
    effort: node.effort ?? agent.defaults.effort,
    outputSchema: node.outputSchema,
  };

  if (node.thinking !== undefined) request.thinking = node.thinking;

  if (node.systemPrompt !== undefined) request.systemPrompt = node.systemPrompt;

  if (attached.allowedTools.length > 0) request.allowedTools = attached.allowedTools;

  if (attached.mcpConfig !== undefined) request.mcpConfig = attached.mcpConfig;

  if (node.session !== undefined) request.session = { mode: node.session };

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
  const agent = context.agents.get(node.agent);

  if (agent === undefined) {
    throw new InvocationError(`Node "${node.id}" references undefined agent "${node.agent}".`);
  }

  const request: InvocationRequest = {
    prompt: renderTemplate(node.prompt, context.template),
    permissionMode: context.config.claude.permissionMode,
    model: agent.defaults.model,
    effort: agent.defaults.effort,
    outputSchema: node.outputSchema,
  };

  const guards = toInvocationGuards(node.guards);

  if (guards !== undefined) request.guards = guards;

  if (context.addDirs !== undefined && context.addDirs.length > 0) {
    request.addDirs = [...context.addDirs];
  }

  return request;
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
