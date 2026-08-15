import { FLOW_SCHEMA, type Flow, NodeType } from '../../src/flows/model.js';
import { EventType, NodeState } from '../../src/runs/model.js';
import { RunState } from '../../src/scheduler/state.js';

function node(id: string): unknown {
  return { id, name: id, type: NodeType.Agent, agent: 'claude', prompt: 'p', outputSchema: {} };
}

function twoNodeFlow(): Flow {
  return FLOW_SCHEMA.parse({
    version: 1,
    id: 'f',
    name: 'F',
    entry: ['a'],
    nodes: [node('a'), node('b')],
    edges: [],
  });
}

describe('RunState', () => {
  it('starts every node pending at iteration zero', () => {
    const state = new RunState(twoNodeFlow());

    expect(state.stateOf('a')).toBe(NodeState.Pending);
    expect(state.stateOf('b')).toBe(NodeState.Pending);
    expect(state.iterationOf('a')).toBe(0);
  });

  it('advances iterations one at a time', () => {
    const state = new RunState(twoNodeFlow());

    expect(state.enterIteration('a')).toBe(1);
    expect(state.enterIteration('a')).toBe(2);
    expect(state.iterationOf('a')).toBe(2);
  });

  it('transitions state and emits a node.state event carrying the iteration', () => {
    const state = new RunState(twoNodeFlow());
    state.enterIteration('a');

    const event = state.enter('a', NodeState.Running);

    expect(state.stateOf('a')).toBe(NodeState.Running);
    expect(event).toEqual({
      type: EventType.NodeStateChanged,
      nodeId: 'a',
      state: NodeState.Running,
      iteration: 1,
    });
  });

  it('sets state silently without producing an event', () => {
    const state = new RunState(twoNodeFlow());

    state.setState('b', NodeState.Skipped);

    expect(state.stateOf('b')).toBe(NodeState.Skipped);
  });

  it('records outputs, answers, and the session a node runs in', () => {
    const state = new RunState(twoNodeFlow());

    state.setOutput('a', { status: 'passed' });
    state.setAnswer('b', 'choice');
    state.setActiveSession('a', 'sess-1');

    expect(state.outputOf('a')).toEqual({ status: 'passed' });
    expect(state.activeSessionOf('a')).toBe('sess-1');
    expect(state.lastSessionOf('a')).toBeUndefined();
  });

  it('scratches a node session when the node finishes, keeping it as its last one', () => {
    const state = new RunState(twoNodeFlow());

    state.setActiveSession('a', 'sess-1');
    state.enter('a', NodeState.Succeeded);

    expect(state.activeSessionOf('a')).toBeUndefined();
    expect(state.lastSessionOf('a')).toBe('sess-1');
  });

  it('keeps a running node its session, so an unfinished node can be re-entered', () => {
    const state = new RunState(twoNodeFlow());

    state.setActiveSession('a', 'sess-1');
    state.enter('a', NodeState.Running);
    state.setState('a', NodeState.Pending);

    expect(state.activeSessionOf('a')).toBe('sess-1');
  });

  it('starts a looping node on a fresh session each iteration', () => {
    const state = new RunState(twoNodeFlow());

    state.setActiveSession('a', 'sess-1');
    state.enter('a', NodeState.Succeeded);
    state.setState('a', NodeState.Pending);
    state.enterIteration('a');
    state.setActiveSession('a', 'sess-2');

    expect(state.activeSessionOf('a')).toBe('sess-2');
    expect(state.lastSessionOf('a')).toBe('sess-1');
  });

  it('exposes a template context built from outputs, answers, vars, and input', () => {
    const state = new RunState(twoNodeFlow(), {
      vars: { branch: 'main' },
      input: { goal: 'ship' },
    });
    state.setOutput('a', { diff: 'x' });
    state.setAnswer('b', 'pick');

    expect(state.templateContext()).toEqual({
      outputs: { a: { diff: 'x' } },
      answers: { b: 'pick' },
      vars: { branch: 'main' },
      input: { goal: 'ship' },
    });
  });

  it('scopes the condition context iteration to the given node', () => {
    const state = new RunState(twoNodeFlow(), { vars: { retries: 2 } });
    state.setOutput('a', { status: 'failed' });
    state.enterIteration('a');
    state.enterIteration('a');

    expect(state.conditionContext('a')).toEqual({
      outputs: { a: { status: 'failed' } },
      answers: {},
      vars: { retries: 2 },
      input: undefined,
      iteration: 2,
    });
  });
});
