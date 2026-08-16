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
} from '../../src/runner/adapter.js';
import {
  EventType,
  type JsonValue,
  type MoiraiEvent,
  NodeState,
  RunStatus,
} from '../../src/runs/model.js';
import { AskClient } from '../../src/clarify/ask-client.js';
import {
  RUN_SNAPSHOT_SCHEMA,
  type RunSnapshot,
  SNAPSHOT_VERSION,
} from '../../src/history/model.js';
import { type RunStore } from '../../src/history/store.js';
import { type ClarifyBridge } from '../../src/scheduler/control.js';
import { type ExecutionContext, type RunResult } from '../../src/scheduler/executor.js';
import { Run } from '../../src/scheduler/run.js';

function clarifySocketPath(request: InvocationRequest): string {
  const config = request.mcpConfig as
    { mcpServers?: { moirai?: { env?: { MOIRAI_IPC?: string } } } } | undefined;
  const socketPath = config?.mcpServers?.moirai?.env?.MOIRAI_IPC;

  if (socketPath === undefined) throw new Error('clarify bridge was not injected');

  return socketPath;
}

const agentDefinition: AgentDefinition = AGENT_DEFINITION_SCHEMA.parse({
  id: 'claude',
  adapter: Adapter.ClaudeCli,
  defaults: { model: 'sonnet', effort: 'medium' },
});

function fakeAdapter(): CliAdapter {
  return {
    id: Adapter.ClaudeCli,
    capabilities: ADAPTER_CAPABILITIES[Adapter.ClaudeCli],
    resolveBinary: () => ({ path: 'claude', source: BinarySource.Path }),
    buildInvocation: () => ({ argv: [] }),
    // eslint-disable-next-line @typescript-eslint/require-await
    async *run(): AsyncGenerator<MoiraiEvent, RunSummary> {
      return { isError: false, usd: 0, output: {} };
    },
  };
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

function gatedFlow(): Flow {
  return FLOW_SCHEMA.parse({
    version: 1,
    id: 'f',
    name: 'F',
    entry: ['a'],
    nodes: [agentNode('a', { approval: { required: true } }), agentNode('b')],
    edges: [{ id: 'a-b', from: 'a', to: 'b', kind: EdgeKind.Always }],
  });
}

function linearFlow(): Flow {
  return FLOW_SCHEMA.parse({
    version: 1,
    id: 'f',
    name: 'F',
    entry: ['a'],
    nodes: [agentNode('a'), agentNode('b')],
    edges: [{ id: 'a-b', from: 'a', to: 'b', kind: EdgeKind.Always }],
  });
}

function memoryStore(): RunStore & { events: MoiraiEvent[]; closed: boolean } {
  const store = {
    events: [] as MoiraiEvent[],
    closed: false,
    append(event: MoiraiEvent): Promise<void> {
      store.events.push(event);

      return Promise.resolve();
    },
    save(): Promise<void> {
      return Promise.resolve();
    },
    close(): Promise<void> {
      store.closed = true;

      return Promise.resolve();
    },
  };

  return store;
}

function checkpoint(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return RUN_SNAPSHOT_SCHEMA.parse({
    version: SNAPSHOT_VERSION,
    runId: 'run-1',
    flowId: 'f',
    vars: {},
    nodes: {
      a: { state: NodeState.Pending, iteration: 0 },
      b: { state: NodeState.Pending, iteration: 0 },
    },
    signals: {},
    pauses: [],
    sessions: [],
    totals: { usd: 0, ms: 0, nodes: 0 },
    ...overrides,
  });
}

async function driveRun(
  react: (run: Run, event: MoiraiEvent) => void,
  flow: Flow = gatedFlow(),
  extra: Partial<ExecutionContext> = {},
): Promise<{ events: MoiraiEvent[]; result: RunResult; run: Run }> {
  const run = new Run({
    flow,
    config: CONFIG_SCHEMA.parse({ version: 1 }),
    agents: new Map([['claude', agentDefinition]]),
    tools: new Map(),
    runId: 'run-1',
    getAdapter: () => fakeAdapter(),
    now: () => 0,
    ...extra,
  });
  const events: MoiraiEvent[] = [];
  const collecting = (async () => {
    for await (const event of run.watchEvents()) {
      events.push(event);
      react(run, event);
    }
  })();
  const result = await run.start();
  await collecting;

  return { events, result, run };
}

function finalStates(events: MoiraiEvent[]): Record<string, NodeState> {
  const states: Record<string, NodeState> = {};

  for (const event of events) {
    if (event.type === EventType.NodeStateChanged) states[event.nodeId] = event.state;
  }

  return states;
}

describe('Run', () => {
  it('exposes the run id and brackets the event stream', async () => {
    const { events, run } = await driveRun((r, event) => {
      if (event.type === EventType.NodeApprovalRequest) r.approve(event.nodeId);
    });

    expect(run.id).toBe('run-1');
    expect(events[0]?.type).toBe(EventType.RunStarted);
    expect(events.at(-1)?.type).toBe(EventType.RunFinished);
  });

  it('routes onward when a gate is approved from an event handler', async () => {
    const { events, result } = await driveRun((run, event) => {
      if (event.type === EventType.NodeApprovalRequest) run.approve(event.nodeId);
    });

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
  });

  it('stops the run when a gate is rejected', async () => {
    const { events, result } = await driveRun((run, event) => {
      if (event.type === EventType.NodeApprovalRequest) run.reject(event.nodeId, { reason: 'no' });
    });

    expect(result.status).toBe(RunStatus.Canceled);
    expect(finalStates(events).b).toBeUndefined();
  });

  it('cancels the run when asked at a gate', async () => {
    const { events, result } = await driveRun((run, event) => {
      if (event.type === EventType.NodeApprovalRequest) run.cancel();
    });

    expect(result.status).toBe(RunStatus.Canceled);
    expect(finalStates(events).b).toBeUndefined();
  });

  it('runs nothing when it was canceled before it started', async () => {
    const run = new Run({
      flow: linearFlow(),
      config: CONFIG_SCHEMA.parse({ version: 1 }),
      agents: new Map([['claude', agentDefinition]]),
      tools: new Map(),
      runId: 'run-1',
      getAdapter: () => fakeAdapter(),
      now: () => 0,
    });

    run.cancel();

    const events: MoiraiEvent[] = [];
    const collecting = (async () => {
      for await (const event of run.watchEvents()) events.push(event);
    })();
    const result = await run.start();

    await collecting;

    expect(result.status).toBe(RunStatus.Canceled);
    expect(events.filter((event) => event.type === EventType.NodeStateChanged)).toEqual([]);
  });

  it('holds the node a pause names until it is resumed', async () => {
    const { events, result } = await driveRun((run, event) => {
      if (event.type === EventType.RunStarted) run.pause({ nodeId: 'b', reason: 'hold b' });

      if (
        event.type === EventType.NodeStateChanged &&
        event.nodeId === 'a' &&
        event.state === NodeState.Succeeded
      ) {
        run.resume({ nodeId: 'b' });
      }
    }, linearFlow());

    const resumed = events.findIndex((event) => event.type === EventType.RunResumed);
    const started = events.findIndex(
      (event) =>
        event.type === EventType.NodeStateChanged &&
        event.nodeId === 'b' &&
        event.state === NodeState.Running,
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
    expect(events.filter((event) => event.type === EventType.RunPaused)).toEqual([
      { type: EventType.RunPaused, nodeId: 'b', reason: 'hold b' },
    ]);
    expect(events.filter((event) => event.type === EventType.RunResumed)).toEqual([
      { type: EventType.RunResumed, nodeId: 'b', reason: 'resumed by request' },
    ]);
    expect(started).toBeGreaterThan(resumed);
  });

  it('queues a pause raised before the run starts and ignores repeats', async () => {
    const run = new Run({
      flow: linearFlow(),
      config: CONFIG_SCHEMA.parse({ version: 1 }),
      agents: new Map([['claude', agentDefinition]]),
      tools: new Map(),
      runId: 'run-1',
      getAdapter: () => fakeAdapter(),
      now: () => 0,
    });

    run.pause();
    run.pause({ reason: 'ignored, already paused' });
    run.resume({ nodeId: 'a' });

    const events: MoiraiEvent[] = [];
    const collecting = (async () => {
      for await (const event of run.watchEvents()) {
        events.push(event);
        if (event.type === EventType.RunPaused) run.resume();
      }
    })();
    const result = await run.start();
    await collecting;

    const resumed = events.findIndex((event) => event.type === EventType.RunResumed);
    const started = events.findIndex(
      (event) =>
        event.type === EventType.NodeStateChanged &&
        event.nodeId === 'a' &&
        event.state === NodeState.Running,
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(events.filter((event) => event.type === EventType.RunPaused)).toEqual([
      { type: EventType.RunPaused, nodeId: undefined, reason: 'paused by request' },
    ]);
    expect(started).toBeGreaterThan(resumed);
  });

  it('records the run in its store and closes it at the end', async () => {
    const store = memoryStore();

    const { events, result } = await driveRun(() => undefined, linearFlow(), {
      openStore: () => Promise.resolve(store),
    });

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(store.events).toEqual(events);
    expect(store.closed).toBe(true);
  });

  it('brings a checkpointed run back held until it is resumed', async () => {
    const { events, result } = await driveRun(
      (run, event) => {
        if (event.type === EventType.RunPaused) run.resume();
      },
      linearFlow(),
      { snapshot: checkpoint() },
    );

    const resumed = events.findIndex((event) => event.type === EventType.RunResumed);
    const started = events.findIndex(
      (event) =>
        event.type === EventType.NodeStateChanged &&
        event.nodeId === 'a' &&
        event.state === NodeState.Running,
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(events.filter((event) => event.type === EventType.RunPaused)).toEqual([
      { type: EventType.RunPaused, nodeId: undefined, reason: 'resumed from checkpoint' },
    ]);
    expect(started).toBeGreaterThan(resumed);
  });

  it('re-raises the pauses a checkpoint was holding', async () => {
    const { events, result } = await driveRun(
      (run, event) => {
        if (event.type !== EventType.RunPaused) return;

        run.resume({ nodeId: event.nodeId, reason: 'carry on' });
      },
      linearFlow(),
      {
        snapshot: checkpoint({
          pauses: [{ reason: 'inspecting the run' }, { nodeId: 'b', reason: 'holding b' }],
        }),
      },
    );

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(events.filter((event) => event.type === EventType.RunPaused)).toEqual([
      { type: EventType.RunPaused, nodeId: undefined, reason: 'inspecting the run' },
      { type: EventType.RunPaused, nodeId: 'b', reason: 'holding b' },
    ]);
    expect(finalStates(events)).toEqual({ a: NodeState.Succeeded, b: NodeState.Succeeded });
  });

  it('lifts a pause when the run is canceled', async () => {
    const { events, result } = await driveRun((run, event) => {
      if (event.type === EventType.RunStarted) run.pause();

      if (event.type === EventType.RunPaused) run.cancel();
    }, linearFlow());

    expect(result.status).toBe(RunStatus.Canceled);
    expect(events.filter((event) => event.type === EventType.RunResumed)).toEqual([
      { type: EventType.RunResumed, nodeId: undefined, reason: 'run canceled' },
    ]);
    expect(finalStates(events).b).toBeUndefined();
  });

  it('pauses a node for a clarify question and resumes it with the answer', async () => {
    let deliver: (value: JsonValue) => void = () => {};
    const answered = new Promise<JsonValue>((resolve) => {
      deliver = resolve;
    });

    const bridge: ClarifyBridge = {
      async *watchQuestions() {
        yield {
          question: { nodeId: 'a', prompt: 'Which option?', allowFreeform: true },
          respond: (value) => deliver(value),
        };
      },
    };

    const adapter: CliAdapter = {
      id: Adapter.ClaudeCli,
      capabilities: ADAPTER_CAPABILITIES[Adapter.ClaudeCli],
      resolveBinary: () => ({ path: 'claude', source: BinarySource.Path }),
      buildInvocation: () => ({ argv: [] }),
      async *run(): AsyncGenerator<MoiraiEvent, RunSummary> {
        const picked = await answered;
        return { isError: false, usd: 0, output: { picked } };
      },
    };

    const run = new Run({
      flow: FLOW_SCHEMA.parse({
        version: 1,
        id: 'f',
        name: 'F',
        entry: ['a'],
        nodes: [agentNode('a')],
        edges: [],
      }),
      config: CONFIG_SCHEMA.parse({ version: 1 }),
      agents: new Map([['claude', agentDefinition]]),
      tools: new Map(),
      runId: 'run-1',
      getAdapter: () => adapter,
      clarify: bridge,
      now: () => 0,
    });

    const events: MoiraiEvent[] = [];
    const collecting = (async () => {
      for await (const event of run.watchEvents()) {
        events.push(event);
        if (event.type === EventType.NodeQuestion) run.answer(event.nodeId, 'B');
      }
    })();
    const result = await run.start();
    await collecting;

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(result.outputs.a).toEqual({ picked: 'B' });
    expect(
      events.some((e) => e.type === EventType.NodeQuestion && e.prompt === 'Which option?'),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === EventType.NodeStateChanged &&
          e.nodeId === 'a' &&
          e.state === NodeState.AwaitingInput,
      ),
    ).toBe(true);
  });

  it('stands up its own socket bridge for a clarifying flow and answers over it', async () => {
    const adapter: CliAdapter = {
      id: Adapter.ClaudeCli,
      capabilities: ADAPTER_CAPABILITIES[Adapter.ClaudeCli],
      resolveBinary: () => ({ path: 'claude', source: BinarySource.Path }),
      buildInvocation: () => ({ argv: [] }),
      async *run(
        nodeId: string,
        request: InvocationRequest,
      ): AsyncGenerator<MoiraiEvent, RunSummary> {
        const picked = await new AskClient(clarifySocketPath(request)).ask({
          nodeId,
          prompt: 'Pick one',
          allowFreeform: true,
        });
        return { isError: false, usd: 0, output: { picked } };
      },
    };

    const run = new Run({
      flow: FLOW_SCHEMA.parse({
        version: 1,
        id: 'f',
        name: 'F',
        entry: ['a'],
        nodes: [agentNode('a', { interaction: { clarify: true } })],
        edges: [],
      }),
      config: CONFIG_SCHEMA.parse({ version: 1 }),
      agents: new Map([['claude', agentDefinition]]),
      tools: new Map(),
      runId: 'run-1',
      getAdapter: () => adapter,
      now: () => 0,
    });

    const collecting = (async () => {
      for await (const event of run.watchEvents()) {
        if (event.type === EventType.NodeQuestion) run.answer(event.nodeId, 'chosen');
      }
    })();
    const result = await run.start();
    await collecting;

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(result.outputs.a).toEqual({ picked: 'chosen' });
  });
});
