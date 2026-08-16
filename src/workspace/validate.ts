import {
  type AgentNode,
  ApprovalReject,
  type Flow,
  type FlowNode,
  NodeType,
  type RouterNode,
} from '../flows/model.js';
import { type AgentDefinition } from '../agents/model.js';
import { type ToolDefinition } from '../tools/model.js';

/** The registries a flow is checked against — what a {@link Workspace} brings to the check. */
export interface WorkspaceRegistries {
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
}

/** `onReject` carries either this sentinel or an edge id, so it is typed as a plain string. */
const STOP_ON_REJECT: string = ApprovalReject.Stop;

/** What kind of problem a flow has, so an editor can style and group its findings. */
export enum FlowIssueCode {
  NoEntry = 'noEntry',
  UnknownEntry = 'unknownEntry',
  DuplicateNodeId = 'duplicateNodeId',
  DuplicateEdgeId = 'duplicateEdgeId',
  UnknownEdgeSource = 'unknownEdgeSource',
  UnknownEdgeTarget = 'unknownEdgeTarget',
  UnknownAgent = 'unknownAgent',
  UnknownTool = 'unknownTool',
  IncompatibleTool = 'incompatibleTool',
  UnknownCandidate = 'unknownCandidate',
  UnreachableCandidate = 'unreachableCandidate',
  UnknownRejectEdge = 'unknownRejectEdge',
}

/** One problem found in a flow, addressed to the node or edge that carries it. */
export interface FlowIssue {
  code: FlowIssueCode;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

/**
 * Check a flow against the workspace it belongs to, reporting instead of throwing: an editor wants
 * every problem of a half-written graph at once, where a run wants to refuse the first one. The
 * graph checks mirror what {@link FlowGraph} enforces at run time; the rest — agents, tools, router
 * candidates, rejection edges — can only be answered with the workspace's registries in hand.
 */
export function validateFlow(workspace: WorkspaceRegistries, flow: Flow): FlowIssue[] {
  const issues: FlowIssue[] = [];
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();

  for (const node of flow.nodes) {
    if (nodeIds.has(node.id)) {
      issues.push({
        code: FlowIssueCode.DuplicateNodeId,
        message: `Duplicate node id "${node.id}".`,
        nodeId: node.id,
      });
      continue;
    }

    nodeIds.add(node.id);
  }

  if (flow.entry.length === 0) {
    issues.push({ code: FlowIssueCode.NoEntry, message: 'Flow has no entry nodes.' });
  }

  for (const entryId of flow.entry) {
    if (nodeIds.has(entryId)) continue;

    issues.push({
      code: FlowIssueCode.UnknownEntry,
      message: `Entry node "${entryId}" is not in the flow.`,
      nodeId: entryId,
    });
  }

  for (const edge of flow.edges) {
    if (edgeIds.has(edge.id)) {
      issues.push({
        code: FlowIssueCode.DuplicateEdgeId,
        message: `Duplicate edge id "${edge.id}".`,
        edgeId: edge.id,
      });
    }

    edgeIds.add(edge.id);

    if (!nodeIds.has(edge.from)) {
      issues.push({
        code: FlowIssueCode.UnknownEdgeSource,
        message: `Edge "${edge.id}" starts from unknown node "${edge.from}".`,
        edgeId: edge.id,
      });
    }

    if (!nodeIds.has(edge.to)) {
      issues.push({
        code: FlowIssueCode.UnknownEdgeTarget,
        message: `Edge "${edge.id}" points to unknown node "${edge.to}".`,
        edgeId: edge.id,
      });
    }
  }

  for (const node of flow.nodes) {
    issues.push(...validateNode(workspace, flow, node, nodeIds));
  }

  return issues;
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

  issues.push(...validateRejectEdge(flow, node));

  return issues;
}

/** The node's agent has to be registered, and each attached tool usable by that agent. */
function validateAgentUse(
  workspace: WorkspaceRegistries,
  node: AgentNode | RouterNode,
): FlowIssue[] {
  const agent = workspace.agents.get(node.agent);

  if (agent === undefined) {
    return [
      {
        code: FlowIssueCode.UnknownAgent,
        message: `Node "${node.id}" references undefined agent "${node.agent}".`,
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
