import {
  type Edge,
  type Flow,
  type FlowIssue,
  FlowIssueCode,
  type FlowNode,
} from '../flows/model.js';
import { GraphError } from './graph-error.js';

/**
 * A validated flow graph: node and edge indexes, adjacency in both directions, and the set of
 * loop back-edges (loop-closing edges found by a depth-first search from the entry nodes). The
 * constructor throws a {@link GraphError} on the first problem {@link FlowGraph.findIssues} finds,
 * which is the same check an editor runs to list them all.
 */
export class FlowGraph {
  readonly nodes: ReadonlyMap<string, FlowNode>;
  readonly edges: ReadonlyMap<string, Edge>;
  readonly entry: readonly string[];
  readonly outgoingEdges: ReadonlyMap<string, readonly Edge[]>;
  readonly incomingEdges: ReadonlyMap<string, readonly Edge[]>;
  /** Ids of edges that close a loop — they point back to an ancestor in a DFS from the entry. */
  readonly backEdgeIds: ReadonlySet<string>;

  constructor(flow: Flow) {
    const [firstIssue] = FlowGraph.findIssues(flow);

    if (firstIssue) throw new GraphError(firstIssue.message);

    const nodes = new Map(flow.nodes.map((node): [string, FlowNode] => [node.id, node]));
    const edges = new Map(flow.edges.map((edge): [string, Edge] => [edge.id, edge]));
    const outgoingEdges = new Map<string, Edge[]>();
    const incomingEdges = new Map<string, Edge[]>();

    for (const node of flow.nodes) {
      outgoingEdges.set(node.id, []);
      incomingEdges.set(node.id, []);
    }

    for (const edge of flow.edges) {
      outgoingEdges.get(edge.from)?.push(edge);
      incomingEdges.get(edge.to)?.push(edge);
    }

    this.nodes = nodes;
    this.edges = edges;
    this.entry = flow.entry;
    this.outgoingEdges = outgoingEdges;
    this.incomingEdges = incomingEdges;
    this.backEdgeIds = FlowGraph.#classifyBackEdges(flow.entry, outgoingEdges);
  }

  /**
   * Everything structurally wrong with a flow, in reading order: ids used twice, edges hanging off
   * nothing, an entry that names no node. Reported rather than thrown, so an editor can show a
   * half-written graph's problems at once while a run refuses on the first of them.
   */
  static findIssues(flow: Flow): FlowIssue[] {
    const issues: FlowIssue[] = [];
    const nodeIds = new Set<string>();
    const edgeIds = new Set<string>();

    for (const node of flow.nodes) {
      if (nodeIds.has(node.id)) {
        issues.push({
          code: FlowIssueCode.DuplicateNodeId,
          message: `Duplicate node id: "${node.id}".`,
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
        message: `Entry references unknown node "${entryId}".`,
        nodeId: entryId,
      });
    }

    for (const edge of flow.edges) {
      if (edgeIds.has(edge.id)) {
        issues.push({
          code: FlowIssueCode.DuplicateEdgeId,
          message: `Duplicate edge id: "${edge.id}".`,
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

    return issues;
  }

  /**
   * The incoming edges that make up a node's wait-all join: every incoming edge except loop
   * back-edges, which re-arm the node on a later iteration rather than gate its first run.
   */
  forwardIncoming(nodeId: string): readonly Edge[] {
    return (this.incomingEdges.get(nodeId) ?? []).filter((edge) => !this.backEdgeIds.has(edge.id));
  }

  /**
   * The nodes that make up the loop closed by a back-edge — those on a forward path from the
   * edge's target (the loop header) to its source. When the back-edge fires, exactly these nodes
   * are reset for the next iteration. Throws a {@link GraphError} for an id that is not a back-edge.
   */
  loopBody(backEdgeId: string): ReadonlySet<string> {
    const backEdge = this.edges.get(backEdgeId);

    if (!backEdge) throw new GraphError(`Unknown edge id: "${backEdgeId}".`);

    if (!this.backEdgeIds.has(backEdgeId)) {
      throw new GraphError(`Edge "${backEdgeId}" is not a loop back-edge.`);
    }

    const fromHeader = this.#reachable(backEdge.to, this.outgoingEdges, (edge) => edge.to);
    const toSource = this.#reachable(backEdge.from, this.incomingEdges, (edge) => edge.from);
    const body = new Set<string>();

    for (const nodeId of fromHeader) {
      if (toSource.has(nodeId)) body.add(nodeId);
    }

    return body;
  }

  /** Nodes reachable from `start` along forward (non-back) edges, following `selectNext` at each step. */
  #reachable(
    start: string,
    adjacency: ReadonlyMap<string, readonly Edge[]>,
    selectNext: (edge: Edge) => string,
  ): Set<string> {
    const seen = new Set<string>([start]);
    const stack = [start];

    while (stack.length > 0) {
      const nodeId = stack.pop();

      if (!nodeId) continue;

      for (const edge of adjacency.get(nodeId) ?? []) {
        if (this.backEdgeIds.has(edge.id)) continue;

        const nextId = selectNext(edge);

        if (!seen.has(nextId)) {
          seen.add(nextId);
          stack.push(nextId);
        }
      }
    }

    return seen;
  }

  static #classifyBackEdges(
    entry: readonly string[],
    outgoingEdges: ReadonlyMap<string, readonly Edge[]>,
  ): Set<string> {
    const backEdgeIds = new Set<string>();
    const onStack = new Set<string>();
    const done = new Set<string>();

    const visit = (nodeId: string): void => {
      onStack.add(nodeId);

      for (const edge of outgoingEdges.get(nodeId) ?? []) {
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
}
