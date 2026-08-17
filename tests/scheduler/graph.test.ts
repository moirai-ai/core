import {
  EdgeKind,
  FLOW_SCHEMA,
  type Flow,
  FlowIssueCode,
  NodeType,
} from '../../src/flows/model.js';
import { GraphError } from '../../src/scheduler/graph-error.js';
import { FlowGraph } from '../../src/scheduler/graph.js';

function node(id: string): unknown {
  return { id, name: id, type: NodeType.Agent, agent: 'claude', prompt: 'p', outputSchema: {} };
}

function edge(from: string, to: string): unknown {
  return { id: `${from}-${to}`, from, to, kind: EdgeKind.Always };
}

function flow(input: { entry: string[]; nodes: unknown[]; edges: unknown[] }): Flow {
  return FLOW_SCHEMA.parse({ version: 1, id: 'f', name: 'F', ...input });
}

describe('FlowGraph', () => {
  it('indexes adjacency for a linear flow with no back-edges', () => {
    const graph = new FlowGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'c')],
      }),
    );

    expect([...graph.nodes.keys()]).toEqual(['a', 'b', 'c']);
    expect(graph.outgoingEdges.get('a')?.map((e) => e.id)).toEqual(['a-b']);
    expect(graph.incomingEdges.get('c')?.map((e) => e.id)).toEqual(['b-c']);
    expect(graph.backEdgeIds.size).toBe(0);
  });

  it('classifies a loop-closing edge as a back-edge', () => {
    const graph = new FlowGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'b')],
      }),
    );

    expect([...graph.backEdgeIds]).toEqual(['c-b']);
    expect(graph.forwardIncoming('b').map((e) => e.id)).toEqual(['a-b']);
  });

  it('classifies a self-loop as a back-edge', () => {
    const graph = new FlowGraph(
      flow({ entry: ['a'], nodes: [node('a')], edges: [edge('a', 'a')] }),
    );

    expect([...graph.backEdgeIds]).toEqual(['a-a']);
  });

  it('keeps every incomingEdges edge of a wait-all join as a forward edge', () => {
    const graph = new FlowGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c'), node('d')],
        edges: [edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd')],
      }),
    );

    expect(graph.forwardIncoming('d').map((e) => e.id)).toEqual(['b-d', 'c-d']);
    expect(graph.backEdgeIds.size).toBe(0);
  });

  it('throws for an entry that is not a node', () => {
    expect(() => flow({ entry: ['ghost'], nodes: [node('a')], edges: [] })).not.toThrow();
    expect(() => new FlowGraph(flow({ entry: ['ghost'], nodes: [node('a')], edges: [] }))).toThrow(
      GraphError,
    );
  });

  it('throws for an edge pointing to an unknown node', () => {
    expect(
      () => new FlowGraph(flow({ entry: ['a'], nodes: [node('a')], edges: [edge('a', 'ghost')] })),
    ).toThrow(GraphError);
  });

  it('throws for a duplicate node id', () => {
    expect(
      () => new FlowGraph(flow({ entry: ['a'], nodes: [node('a'), node('a')], edges: [] })),
    ).toThrow(GraphError);
  });
});

describe('loopBody', () => {
  it('returns the nodes on the forward path from the loop header to the back-edge source', () => {
    const graph = new FlowGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'b')],
      }),
    );

    expect([...graph.loopBody('c-b')].toSorted()).toEqual(['b', 'c']);
  });

  it('excludes the loop exit branch and everything upstream of the header', () => {
    const graph = new FlowGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c'), node('d'), node('e')],
        edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('d', 'b'), edge('b', 'e')],
      }),
    );

    expect([...graph.loopBody('d-b')].toSorted()).toEqual(['b', 'c', 'd']);
  });

  it('keeps parallel loops that share a header separate', () => {
    const graph = new FlowGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'a'), edge('a', 'c'), edge('c', 'a')],
      }),
    );

    expect([...graph.backEdgeIds].toSorted()).toEqual(['b-a', 'c-a']);
    expect([...graph.loopBody('b-a')].toSorted()).toEqual(['a', 'b']);
    expect([...graph.loopBody('c-a')].toSorted()).toEqual(['a', 'c']);
  });

  it('returns the single node of a self-loop', () => {
    const graph = new FlowGraph(
      flow({ entry: ['a'], nodes: [node('a')], edges: [edge('a', 'a')] }),
    );

    expect([...graph.loopBody('a-a')]).toEqual(['a']);
  });

  it('throws for an edge that is not a back-edge', () => {
    const graph = new FlowGraph(
      flow({ entry: ['a'], nodes: [node('a'), node('b')], edges: [edge('a', 'b')] }),
    );

    expect(() => graph.loopBody('a-b')).toThrow(GraphError);
  });
});

describe('FlowGraph.findIssues', () => {
  it('finds nothing wrong with a graph that holds together', () => {
    expect(
      FlowGraph.findIssues(
        flow({ entry: ['a'], nodes: [node('a'), node('b')], edges: [edge('a', 'b')] }),
      ),
    ).toEqual([]);
  });

  it('reports every structural problem at once, where the constructor throws on the first', () => {
    const broken = flow({
      entry: [],
      nodes: [node('a'), node('a')],
      edges: [
        { id: 'e', from: 'a', to: 'ghost', kind: EdgeKind.Always },
        { id: 'e', from: 'nowhere', to: 'a', kind: EdgeKind.Always },
      ],
    });

    expect(FlowGraph.findIssues(broken).map((issue) => issue.code)).toEqual([
      FlowIssueCode.DuplicateNodeId,
      FlowIssueCode.NoEntry,
      FlowIssueCode.UnknownEdgeTarget,
      FlowIssueCode.DuplicateEdgeId,
      FlowIssueCode.UnknownEdgeSource,
    ]);
    expect(() => new FlowGraph(broken)).toThrow(GraphError);
  });

  it('addresses each problem to the node or edge that carries it', () => {
    const issues = FlowGraph.findIssues(
      flow({ entry: ['ghost'], nodes: [node('a')], edges: [edge('a', 'nowhere')] }),
    );

    expect(issues.map((issue) => [issue.nodeId, issue.edgeId])).toEqual([
      ['ghost', undefined],
      [undefined, 'a-nowhere'],
    ]);
  });
});
