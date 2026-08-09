import { EdgeKind, FLOW_SCHEMA, type Flow, NodeType } from '../../src/flows/model.js';
import { buildGraph, forwardIncoming, GraphError, loopBody } from '../../src/scheduler/graph.js';

function node(id: string): unknown {
  return { id, name: id, type: NodeType.Agent, agent: 'claude', prompt: 'p', outputSchema: {} };
}

function edge(from: string, to: string): unknown {
  return { id: `${from}-${to}`, from, to, kind: EdgeKind.Always };
}

function flow(input: { entry: string[]; nodes: unknown[]; edges: unknown[] }): Flow {
  return FLOW_SCHEMA.parse({ version: 1, id: 'f', name: 'F', ...input });
}

describe('buildGraph', () => {
  it('indexes adjacency for a linear flow with no back-edges', () => {
    const graph = buildGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'c')],
      }),
    );

    expect([...graph.nodes.keys()]).toEqual(['a', 'b', 'c']);
    expect(graph.outgoing.get('a')?.map((e) => e.id)).toEqual(['a-b']);
    expect(graph.incoming.get('c')?.map((e) => e.id)).toEqual(['b-c']);
    expect(graph.backEdgeIds.size).toBe(0);
  });

  it('classifies a loop-closing edge as a back-edge', () => {
    const graph = buildGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'b')],
      }),
    );

    expect([...graph.backEdgeIds]).toEqual(['c-b']);
    expect(forwardIncoming(graph, 'b').map((e) => e.id)).toEqual(['a-b']);
  });

  it('classifies a self-loop as a back-edge', () => {
    const graph = buildGraph(
      flow({ entry: ['a'], nodes: [node('a')], edges: [edge('a', 'a')] }),
    );

    expect([...graph.backEdgeIds]).toEqual(['a-a']);
  });

  it('keeps every incoming edge of a wait-all join as a forward edge', () => {
    const graph = buildGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c'), node('d')],
        edges: [edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd')],
      }),
    );

    expect(forwardIncoming(graph, 'd').map((e) => e.id)).toEqual(['b-d', 'c-d']);
    expect(graph.backEdgeIds.size).toBe(0);
  });

  it('throws for an entry that is not a node', () => {
    expect(() => flow({ entry: ['ghost'], nodes: [node('a')], edges: [] })).not.toThrow();
    expect(() =>
      buildGraph(flow({ entry: ['ghost'], nodes: [node('a')], edges: [] })),
    ).toThrow(GraphError);
  });

  it('throws for an edge pointing to an unknown node', () => {
    expect(() =>
      buildGraph(flow({ entry: ['a'], nodes: [node('a')], edges: [edge('a', 'ghost')] })),
    ).toThrow(GraphError);
  });

  it('throws for a duplicate node id', () => {
    expect(() =>
      buildGraph(flow({ entry: ['a'], nodes: [node('a'), node('a')], edges: [] })),
    ).toThrow(GraphError);
  });
});

describe('loopBody', () => {
  it('returns the nodes on the forward path from the loop header to the back-edge source', () => {
    const graph = buildGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'b')],
      }),
    );

    expect([...loopBody(graph, 'c-b')].toSorted()).toEqual(['b', 'c']);
  });

  it('excludes the loop exit branch and everything upstream of the header', () => {
    const graph = buildGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c'), node('d'), node('e')],
        edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('d', 'b'), edge('b', 'e')],
      }),
    );

    expect([...loopBody(graph, 'd-b')].toSorted()).toEqual(['b', 'c', 'd']);
  });

  it('keeps parallel loops that share a header separate', () => {
    const graph = buildGraph(
      flow({
        entry: ['a'],
        nodes: [node('a'), node('b'), node('c')],
        edges: [edge('a', 'b'), edge('b', 'a'), edge('a', 'c'), edge('c', 'a')],
      }),
    );

    expect([...graph.backEdgeIds].toSorted()).toEqual(['b-a', 'c-a']);
    expect([...loopBody(graph, 'b-a')].toSorted()).toEqual(['a', 'b']);
    expect([...loopBody(graph, 'c-a')].toSorted()).toEqual(['a', 'c']);
  });

  it('returns the single node of a self-loop', () => {
    const graph = buildGraph(flow({ entry: ['a'], nodes: [node('a')], edges: [edge('a', 'a')] }));

    expect([...loopBody(graph, 'a-a')]).toEqual(['a']);
  });

  it('throws for an edge that is not a back-edge', () => {
    const graph = buildGraph(
      flow({ entry: ['a'], nodes: [node('a'), node('b')], edges: [edge('a', 'b')] }),
    );

    expect(() => loopBody(graph, 'a-b')).toThrow(GraphError);
  });
});
