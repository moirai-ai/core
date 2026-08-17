import {
  Adapter,
  ADAPTER_CAPABILITIES,
  AGENT_DEFINITION_SCHEMA,
  type AgentDefinition,
} from '../../src/agents/model.js';
import { CONFIG_SCHEMA } from '../../src/config/model.js';
import { EdgeKind, FLOW_SCHEMA, type Flow, NodeType } from '../../src/flows/model.js';
import {
  BinarySource,
  type CliAdapter,
  type InvocationRequest,
  type RunSummary,
  SessionMode,
} from '../../src/runner/adapter.js';
import {
  RUN_SNAPSHOT_SCHEMA,
  type RunSnapshot,
  SNAPSHOT_VERSION,
} from '../../src/history/model.js';
import { type RunStore } from '../../src/history/store.js';
import {
  EdgeSignal,
  EventType,
  type JsonValue,
  type MoiraiEvent,
  NodeState,
  RunStatus,
} from '../../src/runs/model.js';
import {
  type ApprovalDecision,
  type ClarifyBridge,
  type PendingPause,
  type RunControl,
} from '../../src/scheduler/control.js';
import { type ExecutionContext, type RunResult } from '../../src/scheduler/context.js';
import { Scheduler } from '../../src/scheduler/executor.js';

const agentDefinition: AgentDefinition = AGENT_DEFINITION_SCHEMA.parse({
  id: 'claude',
  adapter: Adapter.ClaudeCli,
  defaults: { model: 'sonnet', effort: 'medium' },
});

type Reply = (nodeId: string, call: number) => Partial<RunSummary>;

function fakeAdapter(reply: Reply): CliAdapter {
  const calls = new Map<string, number>();

  return {
    id: Adapter.ClaudeCli,
    capabilities: ADAPTER_CAPABILITIES[Adapter.ClaudeCli],
    resolveBinary: () => ({ path: 'claude', source: BinarySource.Path }),
    buildInvocation: () => ({ argv: [] }),
    async *run(nodeId: string): AsyncGenerator<MoiraiEvent, RunSummary> {
      const call = (calls.get(nodeId) ?? 0) + 1;
      calls.set(nodeId, call);

      return { isError: false, usd: 0, output: null, ...reply(nodeId, call) };
    },
  };
}

/** An adapter that keeps the requests it was called with and announces a session each run. */
function recordingAdapter(requests: InvocationRequest[]): CliAdapter {
  return {
    ...fakeAdapter(() => ({})),
    async *run(
      nodeId: string,
      request: InvocationRequest,
    ): AsyncGenerator<MoiraiEvent, RunSummary> {
      requests.push(request);

      yield { type: EventType.NodeSession, nodeId, sessionId: `sess-${requests.length}` };

      return { isError: false, usd: 0, output: { n: requests.length } };
    },
  };
}

function streamingAdapter(text: string): CliAdapter {
  return {
    ...fakeAdapter(() => ({})),
    async *run(nodeId: string): AsyncGenerator<MoiraiEvent, RunSummary> {
      yield { type: EventType.NodeToken, nodeId, text };

      return { isError: false, usd: 0, output: null };
    },
  };
}

async function drive(
  flow: Flow,
  adapter: CliAdapter,
  extra: Partial<ExecutionContext> = {},
  onEvent: (event: MoiraiEvent) => void = () => undefined,
): Promise<{ events: MoiraiEvent[]; result: RunResult }> {
  const context: ExecutionContext = {
    flow,
    config: CONFIG_SCHEMA.parse({ version: 1 }),
    agents: new Map([['claude', agentDefinition]]),
    tools: new Map(),
    runId: 'run-1',
    getAdapter: () => adapter,
    now: () => 0,
    ...extra,
  };
  const generator = Scheduler.execute(context);
  const events: MoiraiEvent[] = [];

  let step = await generator.next();
  while (!step.done) {
    events.push(step.value);
    onEvent(step.value);
    step = await generator.next();
  }

  return { events, result: step.value };
}

function finalStates(events: MoiraiEvent[]): Record<string, NodeState> {
  const states: Record<string, NodeState> = {};

  for (const event of events) {
    if (event.type === EventType.NodeStateChanged) states[event.nodeId] = event.state;
  }

  return states;
}

function indexOfType(events: MoiraiEvent[], type: EventType): number {
  return events.findIndex((event) => event.type === type);
}

function stateIndex(events: MoiraiEvent[], nodeId: string, state: NodeState): number {
  return events.findIndex(
    (event) =>
      event.type === EventType.NodeStateChanged && event.nodeId === nodeId && event.state === state,
  );
}

function runningIndex(events: MoiraiEvent[], nodeId: string): number {
  return stateIndex(events, nodeId, NodeState.Running);
}

function succeededIndex(events: MoiraiEvent[], nodeId: string): number {
  return stateIndex(events, nodeId, NodeState.Succeeded);
}

function tokenIndex(events: MoiraiEvent[], nodeId: string): number {
  return events.findIndex((event) => event.type === EventType.NodeToken && event.nodeId === nodeId);
}

/** The events delivered while the first pause was in force — what a pause must keep empty. */
function heldEvents(events: MoiraiEvent[]): MoiraiEvent[] {
  return events.slice(
    indexOfType(events, EventType.RunPaused) + 1,
    indexOfType(events, EventType.RunResumed),
  );
}

function mentions(events: MoiraiEvent[], nodeId: string): boolean {
  return events.some((event) => 'nodeId' in event && event.nodeId === nodeId);
}

function runningCount(events: MoiraiEvent[], nodeId: string): number {
  return events.filter(
    (event) =>
      event.type === EventType.NodeStateChanged &&
      event.nodeId === nodeId &&
      event.state === NodeState.Running,
  ).length;
}

function agentNode(id: string, extra: Record<string, unknown> = {}): unknown {
  return {
    id,
    name: id,
    type: NodeType.Agent,
    agent: 'claude',
    prompt: 'p',
    outputSchema: {},
    ...extra,
  };
}

function routerNode(id: string, candidates: string[]): unknown {
  return {
    id,
    name: id,
    type: NodeType.Router,
    agent: 'claude',
    prompt: 'p',
    candidates,
    outputSchema: {},
  };
}

function scriptNode(id: string): unknown {
  return { id, name: id, type: NodeType.Script, command: 'echo', outputSchema: {} };
}

function decidingControl(approved: boolean, reason?: string): RunControl {
  return {
    requestApproval: () => Promise.resolve({ approved, reason }),
    requestAnswer: () => Promise.resolve(null),
  };
}

/** A control channel whose pauses and resumes are driven by the test, mirroring what `Run` does. */
class PausingControl implements RunControl {
  readonly #queue: PendingPause[] = [];
  readonly #resumes = new Map<string | undefined, (reason: string) => void>();
  #wake: ((result: IteratorResult<PendingPause>) => void) | undefined;

  requestApproval(): Promise<ApprovalDecision> {
    return Promise.resolve({ approved: true });
  }

  requestAnswer(): Promise<JsonValue> {
    return Promise.resolve(null);
  }

  /** Hand-rolled rather than an async generator, so a pause reaches the executor in one tick. */
  watchPauses(): AsyncIterable<PendingPause> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<PendingPause>> => {
          const pending = this.#queue.shift();

          if (pending) return Promise.resolve({ done: false, value: pending });

          return new Promise((resolve) => {
            this.#wake = resolve;
          });
        },
      }),
    };
  }

  pause(options: { nodeId?: string; reason?: string } = {}): void {
    const pending: PendingPause = {
      nodeId: options.nodeId,
      reason: options.reason ?? 'paused',
      resumed: new Promise((resolve) => {
        this.#resumes.set(options.nodeId, resolve);
      }),
    };
    const wake = this.#wake;

    this.#wake = undefined;

    if (wake) {
      wake({ done: false, value: pending });
      return;
    }

    this.#queue.push(pending);
  }

  resume(options: { nodeId?: string; reason?: string } = {}): void {
    this.#resumes.get(options.nodeId)?.(options.reason ?? 'resumed');
    this.#resumes.delete(options.nodeId);
  }
}

/** A run store kept in memory, standing in for the file-backed one. */
class MemoryRunStore implements RunStore {
  readonly events: MoiraiEvent[] = [];
  readonly snapshots: RunSnapshot[] = [];
  closed = false;

  append(event: MoiraiEvent): Promise<void> {
    this.events.push(event);

    return Promise.resolve();
  }

  save(snapshot: RunSnapshot): Promise<void> {
    this.snapshots.push(RUN_SNAPSHOT_SCHEMA.parse(snapshot));

    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed = true;

    return Promise.resolve();
  }
}

function snapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return RUN_SNAPSHOT_SCHEMA.parse({
    version: SNAPSHOT_VERSION,
    runId: 'run-1',
    flowId: 'f',
    vars: {},
    nodes: {},
    signals: {},
    pauses: [],
    sessions: [],
    totals: { usd: 0, ms: 0, nodes: 0 },
    ...overrides,
  });
}

function edge(from: string, to: string): unknown {
  return { id: `${from}-${to}`, from, to, kind: EdgeKind.Always };
}

function conditionalEdge(from: string, to: string, when: string): unknown {
  return { id: `${from}-${to}`, from, to, kind: EdgeKind.Conditional, when };
}

function flow(input: {
  entry: string[];
  nodes: unknown[];
  edges: unknown[];
  settings?: unknown;
}): Flow {
  return FLOW_SCHEMA.parse({ version: 1, id: 'f', name: 'F', ...input });
}

describe('Scheduler.execute', () => {
  it('runs a linear flow, recording outputs and totals', async () => {
    const adapter = fakeAdapter((id) => ({ output: { node: id }, usd: 0.5 }));

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a'), agentNode('b')], edges: [edge('a', 'b')] }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
    expect(result.outputs).toEqual({ a: { node: 'a' }, b: { node: 'b' } });
    expect(events[0]).toEqual({ type: EventType.RunStarted, runId: 'run-1', flowId: 'f' });
    expect(events.at(-1)).toEqual({
      type: EventType.RunFinished,
      status: RunStatus.Succeeded,
      totals: { usd: 1, ms: 0, nodes: 2 },
    });
  });

  it('takes only the matching conditional branch and skips the other', async () => {
    const adapter = fakeAdapter((id) => (id === 'a' ? { output: { status: 'passed' } } : {}));

    const { events } = await drive(
      flow({
        entry: ['a'],
        nodes: [agentNode('a'), agentNode('b'), agentNode('c')],
        edges: [
          conditionalEdge('a', 'b', "outputs.a.status === 'passed'"),
          conditionalEdge('a', 'c', "outputs.a.status === 'failed'"),
        ],
      }),
      adapter,
    );

    expect(finalStates(events)).toEqual({
      a: NodeState.Succeeded,
      b: NodeState.Succeeded,
      c: NodeState.Skipped,
    });
  });

  it('joins a parallel fan-out exactly once (wait-all)', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({
        entry: ['a'],
        nodes: [agentNode('a'), agentNode('b'), agentNode('c'), agentNode('d')],
        edges: [edge('a', 'b'), edge('a', 'c'), edge('b', 'd'), edge('c', 'd')],
      }),
      adapter,
    );

    expect(finalStates(events).d).toBe(NodeState.Succeeded);
    expect(runningCount(events, 'd')).toBe(1);
    expect(result.status).toBe(RunStatus.Succeeded);
  });

  it('routes to the successors a router chooses and skips the rest', async () => {
    const adapter = fakeAdapter((id) => (id === 'r' ? { output: { next: ['x'] } } : {}));

    const { events } = await drive(
      flow({
        entry: ['r'],
        nodes: [routerNode('r', ['x', 'y']), agentNode('x'), agentNode('y')],
        edges: [edge('r', 'x'), edge('r', 'y')],
      }),
      adapter,
    );

    expect(finalStates(events)).toEqual({
      r: NodeState.Succeeded,
      x: NodeState.Succeeded,
      y: NodeState.Skipped,
    });
  });

  it('exits a loop when its back-edge condition stops holding', async () => {
    const adapter = fakeAdapter((_id, call) => ({ output: { n: call } }));

    const { events, result } = await drive(
      flow({
        entry: ['work'],
        nodes: [agentNode('work')],
        edges: [conditionalEdge('work', 'work', 'outputs.work.n < 3')],
      }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(runningCount(events, 'work')).toBe(3);
    expect(result.outputs.work).toEqual({ n: 3 });
  });

  it('records an answer where later prompts and conditions can read it', async () => {
    const requests: InvocationRequest[] = [];
    let deliver: (value: JsonValue) => void = () => undefined;
    const answered = new Promise<JsonValue>((resolve) => {
      deliver = resolve;
    });
    const bridge: ClarifyBridge = {
      // eslint-disable-next-line @typescript-eslint/require-await
      async *watchQuestions() {
        yield {
          question: { nodeId: 'a', prompt: 'Which one?', allowFreeform: true },
          respond: (value: JsonValue) => deliver(value),
        };
      },
    };
    const adapter: CliAdapter = {
      ...fakeAdapter(() => ({})),
      async *run(
        nodeId: string,
        request: InvocationRequest,
      ): AsyncGenerator<MoiraiEvent, RunSummary> {
        requests.push(request);

        if (nodeId === 'a') await answered;

        return { isError: false, usd: 0, output: {} };
      },
    };

    const { events, result } = await drive(
      flow({
        entry: ['a'],
        nodes: [agentNode('a'), agentNode('b', { prompt: 'chosen {{ answers.a }}' })],
        edges: [conditionalEdge('a', 'b', "answers.a === 'B'")],
      }),
      adapter,
      {
        clarify: bridge,
        control: {
          requestApproval: () => Promise.resolve({ approved: true }),
          requestAnswer: () => Promise.resolve('B'),
        },
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events).b).toBe(NodeState.Succeeded);
    expect(requests.map((request) => request.prompt)).toEqual(['p', 'chosen B']);
  });

  it('starts every loop iteration on a session of its own', async () => {
    const requests: InvocationRequest[] = [];

    const { result } = await drive(
      flow({
        entry: ['work'],
        nodes: [agentNode('work')],
        edges: [conditionalEdge('work', 'work', 'outputs.work.n < 3')],
      }),
      recordingAdapter(requests),
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(requests).toHaveLength(3);
    expect(requests.map((request) => request.session?.id)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('carries a session across iterations for a node that keeps its context', async () => {
    const requests: InvocationRequest[] = [];

    await drive(
      flow({
        entry: ['work'],
        nodes: [agentNode('work', { keepContext: true })],
        edges: [conditionalEdge('work', 'work', 'outputs.work.n < 3')],
      }),
      recordingAdapter(requests),
    );

    expect(requests.map((request) => request.session?.id)).toEqual([undefined, 'sess-1', 'sess-2']);
  });

  it('re-enters an interrupted node in the session it was left in', async () => {
    const requests: InvocationRequest[] = [];

    await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      recordingAdapter(requests),
      {
        snapshot: snapshot({
          nodes: { a: { state: NodeState.Running, iteration: 1, activeSessionId: 'sess-9' } },
          sessions: ['sess-9'],
        }),
      },
    );

    expect(requests[0]?.session).toEqual({
      mode: SessionMode.Resume,
      id: 'sess-9',
      persist: true,
    });
  });

  it('fails a node that loops past the iteration guard', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({
        entry: ['a'],
        nodes: [agentNode('a'), agentNode('b')],
        edges: [edge('a', 'b'), edge('b', 'a')],
        settings: { maxIterations: 3 },
      }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Failed);
    expect(runningCount(events, 'a')).toBe(3);
    expect(events.some((e) => e.type === EventType.Error && e.message.includes('Loop guard'))).toBe(
      true,
    );
  });

  it('fails on a node type the scheduler cannot yet run', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({ entry: ['s'], nodes: [scriptNode('s')], edges: [] }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Failed);
    expect(finalStates(events).s).toBe(NodeState.Failed);
    expect(
      events.some((e) => e.type === EventType.Error && e.message.includes('not yet supported')),
    ).toBe(true);
  });

  it('accepts a node whose output matches its schema', async () => {
    const adapter = fakeAdapter(() => ({ output: { score: 9 } }));
    const schema = {
      type: 'object',
      properties: { score: { type: 'number' } },
      required: ['score'],
    };

    const { result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a', { outputSchema: schema })], edges: [] }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(result.outputs.a).toEqual({ score: 9 });
  });

  it('fails a node whose output violates its schema', async () => {
    const adapter = fakeAdapter(() => ({ output: { status: 'passed' } }));
    const schema = {
      type: 'object',
      properties: { score: { type: 'number' } },
      required: ['score'],
    };

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a', { outputSchema: schema })], edges: [] }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Failed);
    expect(finalStates(events).a).toBe(NodeState.Failed);
    expect(
      events.some((e) => e.type === EventType.Error && e.message.includes('schema validation')),
    ).toBe(true);
  });

  it('fails the run when an adapter reports an error', async () => {
    const adapter = fakeAdapter(() => ({ isError: true }));

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Failed);
    expect(finalStates(events).a).toBe(NodeState.Failed);
  });

  it('routes onward after an approval gate is approved', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({
        entry: ['a'],
        nodes: [agentNode('a', { approval: { required: true } }), agentNode('b')],
        edges: [edge('a', 'b')],
      }),
      adapter,
      { control: decidingControl(true) },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
    expect(events.some((e) => e.type === EventType.NodeApprovalRequest && e.nodeId === 'a')).toBe(
      true,
    );
    expect(
      events.some(
        (e) =>
          e.type === EventType.NodeStateChanged &&
          e.nodeId === 'a' &&
          e.state === NodeState.AwaitingApproval,
      ),
    ).toBe(true);
  });

  it('stops the run when an approval gate is rejected with the default onReject', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({
        entry: ['a'],
        nodes: [agentNode('a', { approval: { required: true } }), agentNode('b')],
        edges: [edge('a', 'b')],
      }),
      adapter,
      { control: decidingControl(false) },
    );

    expect(result.status).toBe(RunStatus.Canceled);
    expect(finalStates(events).a).toBe(NodeState.Succeeded);
    expect(runningCount(events, 'b')).toBe(0);
  });

  it('follows the onReject edge when an approval gate is rejected', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({
        entry: ['a'],
        nodes: [
          agentNode('a', { approval: { required: true, onReject: 'a-c' } }),
          agentNode('b'),
          agentNode('c'),
        ],
        edges: [edge('a', 'b'), edge('a', 'c')],
      }),
      adapter,
      { control: decidingControl(false) },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({
      a: NodeState.Succeeded,
      b: NodeState.Skipped,
      c: NodeState.Succeeded,
    });
  });

  it('holds the node its pause names and lets the other branch run on', async () => {
    const control = new PausingControl();

    const { events, result } = await drive(
      flow({ entry: ['a', 'b'], nodes: [agentNode('a'), agentNode('b')], edges: [] }),
      streamingAdapter('hello'),
      { control },
      (event) => {
        if (runningIndex([event], 'a') === 0) {
          control.pause({ nodeId: 'a', reason: 'inspecting a' });
        }

        if (succeededIndex([event], 'b') === 0) {
          control.resume({ nodeId: 'a', reason: 'carry on' });
        }
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
    expect(events.filter((event) => event.type === EventType.RunPaused)).toEqual([
      { type: EventType.RunPaused, nodeId: 'a', reason: 'inspecting a' },
    ]);
    expect(events.filter((event) => event.type === EventType.RunResumed)).toEqual([
      { type: EventType.RunResumed, nodeId: 'a', reason: 'carry on' },
    ]);
    expect(mentions(heldEvents(events), 'b')).toBe(true);
    expect(mentions(heldEvents(events), 'a')).toBe(false);
    expect(tokenIndex(events, 'a')).toBeGreaterThan(indexOfType(events, EventType.RunResumed));
  });

  it('holds every running branch when the pause names no node', async () => {
    const control = new PausingControl();

    const { events, result } = await drive(
      flow({ entry: ['a', 'b'], nodes: [agentNode('a'), agentNode('b')], edges: [] }),
      streamingAdapter('hello'),
      { control },
      (event) => {
        if (runningIndex([event], 'b') === 0) control.pause();

        if (event.type === EventType.RunPaused) control.resume();
      },
    );

    const resumed = indexOfType(events, EventType.RunResumed);

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
    expect(heldEvents(events)).toEqual([]);
    expect(tokenIndex(events, 'a')).toBeGreaterThan(resumed);
    expect(tokenIndex(events, 'b')).toBeGreaterThan(resumed);
  });

  it('holds back a successor whose start falls under its own pause', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));
    const control = new PausingControl();

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a'), agentNode('b')], edges: [edge('a', 'b')] }),
      adapter,
      { control },
      (event) => {
        if (runningIndex([event], 'a') === 0) control.pause({ nodeId: 'b' });

        if (succeededIndex([event], 'a') === 0) control.resume({ nodeId: 'b' });
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
    expect(runningIndex(events, 'b')).toBeGreaterThan(indexOfType(events, EventType.RunResumed));
  });

  it('queues pauses raised on parallel nodes and surfaces them in order', async () => {
    const control = new PausingControl();

    const { events, result } = await drive(
      flow({ entry: ['a', 'b'], nodes: [agentNode('a'), agentNode('b')], edges: [] }),
      streamingAdapter('hello'),
      { control },
      (event) => {
        if (runningIndex([event], 'a') === 0) control.pause({ nodeId: 'a', reason: 'holding a' });

        if (runningIndex([event], 'b') === 0) control.pause({ nodeId: 'b', reason: 'holding b' });

        if (event.type !== EventType.RunPaused || event.nodeId !== 'b') return;

        control.resume({ nodeId: 'a' });
        control.resume({ nodeId: 'b' });
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(events.filter((event) => event.type === EventType.RunPaused)).toEqual([
      { type: EventType.RunPaused, nodeId: 'a', reason: 'holding a' },
      { type: EventType.RunPaused, nodeId: 'b', reason: 'holding b' },
    ]);
    expect(
      events.flatMap((event) => (event.type === EventType.RunResumed ? [event.nodeId] : [])),
    ).toEqual(['a', 'b']);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
  });

  it('marks a node ready while a pause holds its start', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));
    const control = new PausingControl();

    control.pause({ nodeId: 'a' });

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      adapter,
      { control },
      (event) => {
        if (event.type === EventType.RunPaused) control.resume({ nodeId: 'a' });
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(stateIndex(events, 'a', NodeState.Ready)).toBeGreaterThan(-1);
    expect(runningIndex(events, 'a')).toBeGreaterThan(stateIndex(events, 'a', NodeState.Ready));
    expect(
      events.filter(
        (event) => event.type === EventType.NodeStateChanged && event.state === NodeState.Ready,
      ),
    ).toHaveLength(1);
  });

  it('starts a node a checkpoint left ready', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      adapter,
      { snapshot: snapshot({ nodes: { a: { state: NodeState.Ready, iteration: 1 } } }) },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(runningCount(events, 'a')).toBe(1);
  });

  it('starts no entry node while the run is paused before it begins', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));
    const control = new PausingControl();

    control.pause();

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      adapter,
      { control },
      (event) => {
        if (event.type === EventType.RunPaused) control.resume();
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events).a).toBe(NodeState.Succeeded);
    expect(runningIndex(events, 'a')).toBeGreaterThan(indexOfType(events, EventType.RunResumed));
  });

  it('drops the starts it held back when a paused run is canceled', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));
    const control = new PausingControl();
    const controller = new AbortController();

    control.pause();

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      adapter,
      { control, signal: controller.signal },
      (event) => {
        if (event.type !== EventType.RunPaused) return;

        controller.abort();
        control.resume({ reason: 'run canceled' });
      },
    );

    expect(result.status).toBe(RunStatus.Canceled);
    expect(runningCount(events, 'a')).toBe(0);
  });

  it('records every event and checkpoints the states a run passes through', async () => {
    const adapter = fakeAdapter((id) => ({ output: { node: id }, usd: 0.5 }));
    const store = new MemoryRunStore();

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a'), agentNode('b')], edges: [edge('a', 'b')] }),
      adapter,
      { openStore: () => Promise.resolve(store) },
    );
    const checkpoint = store.snapshots.at(-1);

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(store.events).toEqual(events);
    expect(checkpoint?.nodes).toEqual({
      a: { state: NodeState.Succeeded, iteration: 1, output: { node: 'a' } },
      b: { state: NodeState.Succeeded, iteration: 1, output: { node: 'b' } },
    });
    expect(checkpoint?.signals).toEqual({ 'a-b': EdgeSignal.Fire });
    expect(checkpoint?.totals).toEqual({ usd: 1, ms: 0, nodes: 2 });
  });

  it('checkpoints the session a node announces while it is still running', async () => {
    const store = new MemoryRunStore();
    const adapter: CliAdapter = {
      ...fakeAdapter(() => ({})),
      async *run(nodeId: string): AsyncGenerator<MoiraiEvent, RunSummary> {
        yield { type: EventType.NodeSession, nodeId, sessionId: 'sess-1' };

        return { isError: false, usd: 0, output: null };
      },
    };

    await drive(flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }), adapter, {
      openStore: () => Promise.resolve(store),
    });

    expect(
      store.snapshots.some(
        (taken) =>
          taken.nodes.a?.state === NodeState.Running && taken.nodes.a.activeSessionId === 'sess-1',
      ),
    ).toBe(true);
    expect(store.snapshots.at(-1)?.nodes.a).toEqual({
      state: NodeState.Succeeded,
      iteration: 1,
      output: null,
      lastSessionId: 'sess-1',
    });
    expect(store.snapshots.at(-1)?.sessions).toEqual(['sess-1']);
  });

  it('checkpoints the pauses a run is holding', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));
    const control = new PausingControl();
    const store = new MemoryRunStore();

    await drive(
      flow({ entry: ['a'], nodes: [agentNode('a'), agentNode('b')], edges: [edge('a', 'b')] }),
      adapter,
      { control, openStore: () => Promise.resolve(store) },
      (event) => {
        if (event.type === EventType.RunStarted) control.pause({ nodeId: 'b', reason: 'hold b' });

        if (event.type === EventType.RunPaused) control.resume({ nodeId: 'b' });
      },
    );

    const held = store.snapshots.find((taken) => taken.pauses.length > 0);

    expect(held?.pauses).toEqual([{ nodeId: 'b', reason: 'hold b' }]);
    expect(store.snapshots.at(-1)?.pauses).toEqual([]);
  });

  it('resumes from the checkpoint a finished run wrote, re-running nothing', async () => {
    const adapter = fakeAdapter((id) => ({ output: { node: id } }));
    const store = new MemoryRunStore();
    const twoNodes = flow({
      entry: ['a'],
      nodes: [agentNode('a'), agentNode('b')],
      edges: [edge('a', 'b')],
    });

    await drive(twoNodes, adapter, { openStore: () => Promise.resolve(store) });

    const { events, result } = await drive(twoNodes, adapter, {
      snapshot: store.snapshots.at(-1),
    });

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(result.outputs).toEqual({ a: { node: 'a' }, b: { node: 'b' } });
    expect(events.some((event) => event.type === EventType.NodeStateChanged)).toBe(false);
  });

  it('starts nothing when the run was canceled before it began', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));
    const controller = new AbortController();

    controller.abort();

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a'), agentNode('b')], edges: [edge('a', 'b')] }),
      adapter,
      { signal: controller.signal },
    );

    expect(result.status).toBe(RunStatus.Canceled);
    expect(events.filter((event) => event.type === EventType.NodeStateChanged)).toEqual([]);
  });

  it('picks a checkpointed run up without re-running what finished', async () => {
    const adapter = fakeAdapter((id) => ({ output: { node: id }, usd: 1 }));

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a'), agentNode('b')], edges: [edge('a', 'b')] }),
      adapter,
      {
        snapshot: snapshot({
          nodes: {
            a: { state: NodeState.Succeeded, iteration: 1, output: { node: 'a' } },
            b: { state: NodeState.Pending, iteration: 0 },
          },
          signals: { 'a-b': EdgeSignal.Fire },
          totals: { usd: 1, ms: 40, nodes: 1 },
        }),
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(runningCount(events, 'a')).toBe(0);
    expect(runningCount(events, 'b')).toBe(1);
    expect(result.outputs).toEqual({ a: { node: 'a' }, b: { node: 'b' } });
    expect(result.totals).toEqual({ usd: 2, ms: 40, nodes: 2 });
  });

  it('re-enters a node left running, keeping the iteration it was in', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      adapter,
      {
        snapshot: snapshot({
          nodes: { a: { state: NodeState.Running, iteration: 2, activeSessionId: 'sess-1' } },
        }),
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(
      events.find((event) => event.type === EventType.NodeStateChanged && event.nodeId === 'a'),
    ).toEqual({
      type: EventType.NodeStateChanged,
      nodeId: 'a',
      state: NodeState.Running,
      iteration: 2,
    });
  });

  it('re-announces an approval a checkpointed run was waiting on', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({
        entry: ['a'],
        nodes: [agentNode('a', { approval: { required: true } }), agentNode('b')],
        edges: [edge('a', 'b')],
      }),
      adapter,
      {
        control: decidingControl(true),
        snapshot: snapshot({
          nodes: {
            a: { state: NodeState.AwaitingApproval, iteration: 1, output: { reviewed: true } },
            b: { state: NodeState.Pending, iteration: 0 },
          },
        }),
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(runningCount(events, 'a')).toBe(0);
    expect(events.some((event) => event.type === EventType.NodeApprovalRequest)).toBe(true);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
  });

  it('starts an entry node a checkpoint never got to', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a')], edges: [] }),
      adapter,
      { snapshot: snapshot({ nodes: { a: { state: NodeState.Pending, iteration: 0 } } }) },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(runningCount(events, 'a')).toBe(1);
  });

  it('fails an approval-gated node when no control channel is provided', async () => {
    const adapter = fakeAdapter(() => ({ output: {} }));

    const { events, result } = await drive(
      flow({ entry: ['a'], nodes: [agentNode('a', { approval: { required: true } })], edges: [] }),
      adapter,
    );

    expect(result.status).toBe(RunStatus.Failed);
    expect(finalStates(events).a).toBe(NodeState.Failed);
    expect(
      events.some((e) => e.type === EventType.Error && e.message.includes('no run control')),
    ).toBe(true);
  });
});
