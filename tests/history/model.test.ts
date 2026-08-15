import { EdgeSignal, NodeState } from '../../src/runs/model.js';
import { RUN_SNAPSHOT_SCHEMA, SNAPSHOT_VERSION } from '../../src/history/model.js';

function snapshot(overrides: Record<string, unknown> = {}): unknown {
  return {
    version: SNAPSHOT_VERSION,
    runId: 'run-1',
    flowId: 'f',
    vars: { branch: 'main' },
    nodes: { a: { state: NodeState.Succeeded, iteration: 1, output: { ok: true } } },
    signals: { 'a-b': EdgeSignal.Fire },
    pauses: [],
    sessions: [],
    totals: { usd: 0.5, ms: 12, nodes: 1 },
    ...overrides,
  };
}

describe('RUN_SNAPSHOT_SCHEMA', () => {
  it('accepts a checkpoint of a run in flight', () => {
    const parsed = RUN_SNAPSHOT_SCHEMA.parse(
      snapshot({
        input: { goal: 'ship' },
        nodes: {
          a: { state: NodeState.Succeeded, iteration: 1, output: null, lastSessionId: 'sess-1' },
          b: { state: NodeState.Running, iteration: 2, activeSessionId: 'sess-2' },
        },
        pauses: [{ reason: 'paused by request' }, { nodeId: 'b', reason: 'inspecting b' }],
        sessions: ['sess-1', 'sess-2'],
      }),
    );

    expect(parsed.nodes.b?.activeSessionId).toBe('sess-2');
    expect(parsed.pauses[0]?.nodeId).toBeUndefined();
    expect(parsed.signals['a-b']).toBe(EdgeSignal.Fire);
  });

  it('rejects a snapshot written by another layout version', () => {
    expect(() => RUN_SNAPSHOT_SCHEMA.parse(snapshot({ version: SNAPSHOT_VERSION + 1 }))).toThrow();
  });

  it('rejects an unknown node state', () => {
    expect(() =>
      RUN_SNAPSHOT_SCHEMA.parse(snapshot({ nodes: { a: { state: 'napping', iteration: 1 } } })),
    ).toThrow();
  });

  it('rejects unknown keys', () => {
    expect(() => RUN_SNAPSHOT_SCHEMA.parse(snapshot({ extra: true }))).toThrow();
  });
});
