import {
  type AgentNode,
  ApprovalReject,
  type Flow,
  type FlowIssue,
  FlowIssueCode,
  type FlowNode,
  NodeType,
  type RouterNode,
} from '../flows/model.js';
import { type AgentDefinition } from '../agents/model.js';
import { resolveAgentId } from '../agents/resolve.js';
import { type MoiraiConfig } from '../config/model.js';
import { templateReferences } from '../templating/render.js';
import { TemplateSource } from '../templating/model.js';
import { type ToolDefinition } from '../tools/model.js';

/**
 * What a flow is checked against: the registries its nodes resolve through, and the settings they
 * fall back on — what a {@link Workspace} brings to the check.
 */
export interface WorkspaceRegistries {
  config: MoiraiConfig;
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
}

/** `onReject` carries either this sentinel or an edge id, so it is typed as a plain string. */
const STOP_ON_REJECT: string = ApprovalReject.Stop;

/** The run-state namespaces a template may read from, by their leading segment. */
const SOURCES = new Map<string, TemplateSource>(
  Object.values(TemplateSource).map((source): [string, TemplateSource] => [source, source]),
);

/**
 * What a flow gets wrong about its workspace: an agent nobody registered, a tool its agent cannot
 * use, a router choice that goes nowhere, a rejection edge that does not leave the node. Structural
 * problems of the graph itself are {@link FlowGraph.findIssues}'s to report; `Workspace#validateFlow`
 * puts the two together.
 */
export function findRegistryIssues(workspace: WorkspaceRegistries, flow: Flow): FlowIssue[] {
  return flow.nodes.flatMap((node) => validateNode(workspace, flow, node, collectNodeIds(flow)));
}

function collectNodeIds(flow: Flow): ReadonlySet<string> {
  return new Set(flow.nodes.map((node) => node.id));
}

function validateNode(
  workspace: WorkspaceRegistries,
  flow: Flow,
  node: FlowNode,
  nodeIds: ReadonlySet<string>,
): FlowIssue[] {
  const issues: FlowIssue[] = [];

  if (node.type === NodeType.Agent || node.type === NodeType.Router) {
    issues.push(...validateAgentUse(workspace, node));
  }

  if (node.type === NodeType.Router) issues.push(...validateCandidates(flow, node, nodeIds));

  issues.push(...validateReferences(workspace, node, nodeIds), ...validateRejectEdge(flow, node));

  return issues;
}

/** The templated text a node carries: what a run renders against its state before the node runs. */
function collectTemplates(node: FlowNode): string[] {
  if (node.type === NodeType.Script) return node.input === undefined ? [] : [node.input];

  return [node.prompt];
}

/**
 * Where a node's templates point. A reference that names no node, no declared variable, or no
 * run-state namespace at all renders as `null` — silently, at run time — so it is worth catching
 * while the flow is being written.
 */
function validateReferences(
  workspace: WorkspaceRegistries,
  node: FlowNode,
  nodeIds: ReadonlySet<string>,
): FlowIssue[] {
  const issues: FlowIssue[] = [];

  for (const template of collectTemplates(node)) {
    for (const reference of templateReferences(template)) {
      const [head, name] = reference.split('.').map((segment) => segment.trim());
      const source = SOURCES.get(head ?? '');

      if (source === undefined) {
        issues.push({
          code: FlowIssueCode.UnknownReferenceSource,
          message: `Node "${node.id}" reads {{ ${reference} }}, which is not run state: use outputs, answers, vars, or input.`,
          nodeId: node.id,
        });
        continue;
      }

      if (name === undefined || name === '') continue;

      if (
        (source === TemplateSource.Outputs || source === TemplateSource.Answers) &&
        !nodeIds.has(name)
      ) {
        issues.push({
          code: FlowIssueCode.UnknownReferenceNode,
          message: `Node "${node.id}" reads {{ ${reference} }}, but the flow has no node "${name}".`,
          nodeId: node.id,
        });
        continue;
      }

      if (source === TemplateSource.Vars && !(name in workspace.config.vars)) {
        issues.push({
          code: FlowIssueCode.UnknownReferenceVariable,
          message: `Node "${node.id}" reads {{ ${reference} }}, but the workspace declares no variable "${name}".`,
          nodeId: node.id,
        });
      }
    }
  }

  return issues;
}

/** The node's agent has to be registered, and each attached tool usable by that agent. */
function validateAgentUse(
  workspace: WorkspaceRegistries,
  node: AgentNode | RouterNode,
): FlowIssue[] {
  const agentId = resolveAgentId(node, workspace.config);
  const agent = workspace.agents.get(agentId);

  if (agent === undefined) {
    return [
      {
        code: FlowIssueCode.UnknownAgent,
        message: `Node "${node.id}" references undefined agent "${agentId}".`,
        nodeId: node.id,
      },
    ];
  }

  if (node.type !== NodeType.Agent) return [];

  const issues: FlowIssue[] = [];

  for (const toolId of node.tools ?? []) {
    const tool = workspace.tools.get(toolId);

    if (tool === undefined) {
      if (agent.builtinTools.includes(toolId)) continue;

      issues.push({
        code: FlowIssueCode.UnknownTool,
        message: `Node "${node.id}" attaches tool "${toolId}", which is neither a built-in tool of agent "${agent.id}" nor a registered tool.`,
        nodeId: node.id,
      });
      continue;
    }

    if (tool.compatibleAgents.includes(agent.id)) continue;

    issues.push({
      code: FlowIssueCode.IncompatibleTool,
      message: `Node "${node.id}" attaches tool "${toolId}", which is not compatible with agent "${agent.id}".`,
      nodeId: node.id,
    });
  }

  return issues;
}

/** A router can only choose a node it has an edge to, so its candidates must be both. */
function validateCandidates(
  flow: Flow,
  node: RouterNode,
  nodeIds: ReadonlySet<string>,
): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const targets = new Set(
    flow.edges.filter((edge) => edge.from === node.id).map((edge) => edge.to),
  );

  for (const candidate of node.candidates) {
    if (!nodeIds.has(candidate)) {
      issues.push({
        code: FlowIssueCode.UnknownCandidate,
        message: `Router "${node.id}" may choose "${candidate}", which is not in the flow.`,
        nodeId: node.id,
      });
      continue;
    }

    if (targets.has(candidate)) continue;

    issues.push({
      code: FlowIssueCode.UnreachableCandidate,
      message: `Router "${node.id}" may choose "${candidate}" but has no edge to it, so the choice would go nowhere.`,
      nodeId: node.id,
    });
  }

  return issues;
}

/** A rejection that names an edge has to name one leaving this node, or the run just stops. */
function validateRejectEdge(flow: Flow, node: FlowNode): FlowIssue[] {
  const onReject = node.approval?.onReject;

  if (onReject === undefined || onReject === STOP_ON_REJECT) return [];

  if (flow.edges.some((edge) => edge.id === onReject && edge.from === node.id)) return [];

  return [
    {
      code: FlowIssueCode.UnknownRejectEdge,
      message: `Node "${node.id}" rejects onto edge "${onReject}", which does not leave this node.`,
      nodeId: node.id,
    },
  ];
}
