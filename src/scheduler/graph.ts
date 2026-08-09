import { MoiraiError } from '../error.js';
import { type Edge, type Flow, type FlowNode } from '../flows/model.js';

/** Thrown when a flow's graph is malformed (bad entry, dangling edge, duplicate id). */
export class GraphError extends MoiraiError {}

/** A validated flow graph with precomputed adjacency and loop back-edge classification. */
export interface FlowGraph {
  readonly nodes: ReadonlyMap<string, FlowNode>;
  readonly edges: ReadonlyMap<string, Edge>;
  readonly entry: readonly string[];
  readonly outgoing: ReadonlyMap<string, readonly Edge[]>;
  readonly incoming: ReadonlyMap<string, readonly Edge[]>;
  /** Ids of edges that close a loop — they point back to an ancestor in a DFS from the entry. */
  readonly backEdgeIds: ReadonlySet<string>;
}

/**
 * Validate a flow and precompute its graph: node and edge indexes, adjacency in both directions,
 * and the set of back-edges (loop-closing edges found by a depth-first search from the entry
 * nodes). Throws a {@link GraphError} on a duplicate id, a dangling edge, or a bad entry.
 */
export function buildGraph(flow: Flow): FlowGraph {
  const nodes = indexNodes(flow);
  const edges = indexEdges(flow, nodes);

  validateEntry(flow, nodes);

  const outgoing = new Map<string, Edge[]>();
  const incoming = new Map<string, Edge[]>();

  for (const node of flow.nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
  }

  for (const edge of flow.edges) {
    outgoing.get(edge.from)?.push(edge);
    incoming.get(edge.to)?.push(edge);
  }

  const backEdgeIds = classifyBackEdges(flow.entry, outgoing);

  return { nodes, edges, entry: flow.entry, outgoing, incoming, backEdgeIds };
}

/**
 * The incoming edges that make up a node's wait-all join: every incoming edge except loop
 * back-edges, which re-arm the node on a later iteration rather than gate its first run.
 */
export function forwardIncoming(graph: FlowGraph, nodeId: string): readonly Edge[] {
  const incoming = graph.incoming.get(nodeId) ?? [];

  return incoming.filter((edge) => !graph.backEdgeIds.has(edge.id));
}

/**
 * The nodes that make up the loop closed by a back-edge — those on a forward path from the
 * edge's target (the loop header) to its source. When the back-edge fires, exactly these nodes
 * are reset for the next iteration. Throws a {@link GraphError} for an id that is not a back-edge.
 */
export function loopBody(graph: FlowGraph, backEdgeId: string): ReadonlySet<string> {
  const backEdge = graph.edges.get(backEdgeId);

  if (backEdge === undefined) throw new GraphError(`Unknown edge id: "${backEdgeId}".`);

  if (!graph.backEdgeIds.has(backEdgeId)) {
    throw new GraphError(`Edge "${backEdgeId}" is not a loop back-edge.`);
  }

  const fromHeader = reachable(backEdge.to, graph.outgoing, (edge) => edge.to, graph.backEdgeIds);
  const toSource = reachable(backEdge.from, graph.incoming, (edge) => edge.from, graph.backEdgeIds);
  const body = new Set<string>();

  for (const nodeId of fromHeader) {
    if (toSource.has(nodeId)) body.add(nodeId);
  }

  return body;
}

/** Nodes reachable from `start` along forward (non-back) edges, following `nextOf` at each step. */
function reachable(
  start: string,
  adjacency: ReadonlyMap<string, readonly Edge[]>,
  nextOf: (edge: Edge) => string,
  backEdgeIds: ReadonlySet<string>,
): Set<string> {
  const seen = new Set<string>([start]);
  const stack = [start];

  while (stack.length > 0) {
    const nodeId = stack.pop();

    if (nodeId === undefined) continue;

    for (const edge of adjacency.get(nodeId) ?? []) {
      if (backEdgeIds.has(edge.id)) continue;

      const nextId = nextOf(edge);

      if (!seen.has(nextId)) {
        seen.add(nextId);
        stack.push(nextId);
      }
    }
  }

  return seen;
}

function indexNodes(flow: Flow): Map<string, FlowNode> {
  const nodes = new Map<string, FlowNode>();

  for (const node of flow.nodes) {
    if (nodes.has(node.id)) throw new GraphError(`Duplicate node id: "${node.id}".`);

    nodes.set(node.id, node);
  }

  return nodes;
}

function indexEdges(flow: Flow, nodes: ReadonlyMap<string, FlowNode>): Map<string, Edge> {
  const edges = new Map<string, Edge>();

  for (const edge of flow.edges) {
    if (edges.has(edge.id)) throw new GraphError(`Duplicate edge id: "${edge.id}".`);

    if (!nodes.has(edge.from)) {
      throw new GraphError(`Edge "${edge.id}" starts from unknown node "${edge.from}".`);
    }

    if (!nodes.has(edge.to)) {
      throw new GraphError(`Edge "${edge.id}" points to unknown node "${edge.to}".`);
    }

    edges.set(edge.id, edge);
  }

  return edges;
}

function validateEntry(flow: Flow, nodes: ReadonlyMap<string, FlowNode>): void {
  if (flow.entry.length === 0) throw new GraphError('Flow has no entry nodes.');

  for (const entryId of flow.entry) {
    if (!nodes.has(entryId)) throw new GraphError(`Entry references unknown node "${entryId}".`);
  }
}

function classifyBackEdges(
  entry: readonly string[],
  outgoing: ReadonlyMap<string, readonly Edge[]>,
): Set<string> {
  const backEdgeIds = new Set<string>();
  const onStack = new Set<string>();
  const done = new Set<string>();

  const visit = (nodeId: string): void => {
    onStack.add(nodeId);

    for (const edge of outgoing.get(nodeId) ?? []) {
      if (onStack.has(edge.to)) {
        backEdgeIds.add(edge.id);
      } else if (!done.has(edge.to)) {
        visit(edge.to);
      }
    }

    onStack.delete(nodeId);
    done.add(nodeId);
  };

  for (const entryId of entry) {
    if (!done.has(entryId)) visit(entryId);
  }

  return backEdgeIds;
}
