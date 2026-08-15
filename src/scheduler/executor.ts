import { type Adapter, type AgentDefinition } from '../agents/model.js';
import { type MoiraiConfig, type VarValue } from '../config/model.js';
import { MoiraiError } from '../error.js';
import {
  type AgentNode,
  type Edge,
  EdgeKind,
  type Flow,
  type FlowNode,
  NodeType,
  type RouterNode,
} from '../flows/model.js';
import { evaluateCondition } from '../routing/condition.js';
import { type CliAdapter, type InvocationRequest } from '../runner/adapter.js';
import { type Spawner } from '../runner/process.js';
import { getAdapter as defaultGetAdapter } from '../runner/registry.js';
import {
  EventType,
  type JsonValue,
  type MoiraiEvent,
  NodeState,
  RunStatus,
  type RunTotals,
} from '../runs/model.js';
import { type ToolDefinition } from '../tools/model.js';
import {
  buildInvocationRequest,
  buildRouterInvocationRequest,
  type ClarifyLaunch,
  type InvocationBuildContext,
} from './caller.js';
import {
  type ApprovalDecision,
  type ClarifyBridge,
  type PendingQuestion,
  type RunControl,
} from './control.js';
import { buildGraph, type FlowGraph, forwardIncoming, loopBody } from './graph.js';
import { OutputValidator } from './output.js';
import { RunState } from './state.js';

/** Thrown for a run that cannot proceed (an unsupported node type or a malformed router output). */
export class ExecutionError extends MoiraiError {}

/** Everything needed to execute one flow: the graph, registries, run input, and injectable IO. */
export interface ExecutionContext {
  flow: Flow;
  config: MoiraiConfig;
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
  runId: string;
  input?: JsonValue;
  vars?: Record<string, VarValue>;
  addDirs?: readonly string[];
  getAdapter?: (id: Adapter) => CliAdapter;
  control?: RunControl;
  clarify?: ClarifyBridge;
  clarifyLaunch?: ClarifyLaunch;
  spawn?: Spawner;
  signal?: AbortSignal;
  now?: () => number;
}

/** The terminal outcome of a run: its status, aggregate totals, and every node's output. */
export interface RunResult {
  status: RunStatus;
  totals: RunTotals;
  outputs: Record<string, JsonValue>;
}

/** Whether an edge delivers a run token or a skip token to its target. */
enum EdgeSignal {
  Fire = 'fire',
  Skip = 'skip',
}

/** The result of running one node: its output (on success) or a reason (on failure). */
type SucceededOutcome = { ok: true; output: JsonValue; usd: number; routerNext?: string[] };
type NodeOutcome = SucceededOutcome | { ok: false; message?: string };

/** A resolved wait in the scheduler's race: a node event, a decision, a question, or an answer. */
type LoopSignal =
  | { kind: 'node'; nodeId: string; step: IteratorResult<MoiraiEvent, NodeOutcome> }
  | { kind: 'approval'; nodeId: string; decision: ApprovalDecision }
  | { kind: 'question'; pending: PendingQuestion | null }
  | { kind: 'answer'; nodeId: string; pending: PendingQuestion; value: JsonValue };

/** Mutable bookkeeping threaded through the scheduler's helpers for a single run. */
interface Scheduler {
  readonly context: ExecutionContext;
  readonly graph: FlowGraph;
  readonly state: RunState;
  readonly signals: Map<string, EdgeSignal>;
  readonly running: Map<string, AsyncGenerator<MoiraiEvent, NodeOutcome>>;
  readonly nexts: Map<string, Promise<LoopSignal>>;
  readonly approvals: Map<string, Promise<LoopSignal>>;
  readonly answers: Map<string, Promise<LoopSignal>>;
  readonly pendingOutcomes: Map<string, SucceededOutcome>;
  readonly getAdapter: (id: Adapter) => CliAdapter;
  readonly validator: OutputValidator;
  totalUsd: number;
  succeededCount: number;
  failed: boolean;
  stopped: boolean;
}

/**
 * Execute a flow, streaming {@link MoiraiEvent}s and returning a {@link RunResult}. Entry nodes
 * start immediately; each node's forward incoming edges form a wait-all join, conditional and
 * router edges select successors, and loop back-edges re-arm their header once all of them signal.
 * Ready nodes run concurrently, their event streams merged as they arrive. A node with an approval
 * gate pauses for a decision from the control channel without stalling the other branches.
 */
export async function* execute(context: ExecutionContext): AsyncGenerator<MoiraiEvent, RunResult> {
  const graph = buildGraph(context.flow);
  const scheduler: Scheduler = {
    context,
    graph,
    state: new RunState(context.flow, { vars: context.vars, input: context.input }),
    signals: new Map(),
    running: new Map(),
    nexts: new Map(),
    approvals: new Map(),
    answers: new Map(),
    pendingOutcomes: new Map(),
    getAdapter: context.getAdapter ?? defaultGetAdapter,
    validator: new OutputValidator(),
    totalUsd: 0,
    succeededCount: 0,
    failed: false,
    stopped: false,
  };
  const now = context.now ?? (() => Date.now());
  const startedAt = now();

  yield { type: EventType.RunStarted, runId: context.runId, flowId: context.flow.id };

  const questions = context.clarify?.questions()[Symbol.asyncIterator]();
  let questionNext = questions !== undefined ? primeQuestion(questions) : undefined;

  try {
    for (const entryId of graph.entry) yield* begin(scheduler, entryId);

    while (scheduler.nexts.size > 0 || scheduler.approvals.size > 0 || scheduler.answers.size > 0) {
      const waits = [
        ...scheduler.nexts.values(),
        ...scheduler.approvals.values(),
        ...scheduler.answers.values(),
      ];

      if (questionNext !== undefined) waits.push(questionNext);

      const signal = await Promise.race(waits);

      if (signal.kind === 'question') {
        if (signal.pending === null || questions === undefined) {
          questionNext = undefined;
        } else {
          questionNext = primeQuestion(questions);
          yield* onQuestion(scheduler, signal.pending);
        }
        continue;
      }

      if (signal.kind === 'answer') {
        scheduler.answers.delete(signal.nodeId);
        signal.pending.respond(signal.value);
        yield scheduler.state.enter(signal.nodeId, NodeState.Running);
        continue;
      }

      if (signal.kind === 'approval') {
        scheduler.approvals.delete(signal.nodeId);
        yield* resolveApproval(scheduler, signal.nodeId, signal.decision);
        continue;
      }

      if (!signal.step.done) {
        yield signal.step.value;
        prime(scheduler, signal.nodeId);
        continue;
      }

      scheduler.running.delete(signal.nodeId);
      scheduler.nexts.delete(signal.nodeId);
      yield* settle(scheduler, signal.nodeId, signal.step.value);
    }
  } catch (error) {
    yield { type: EventType.Error, message: errorMessage(error) };
    scheduler.failed = true;
  }

  const status = statusOf(scheduler);
  const totals: RunTotals = { usd: scheduler.totalUsd, ms: now() - startedAt, nodes: scheduler.succeededCount };

  yield { type: EventType.RunFinished, status, totals };

  return { status, totals, outputs: scheduler.state.templateContext().outputs };
}

/** Begin running a node: advance its iteration, spawn its generator, and announce `Running`. */
function* begin(scheduler: Scheduler, nodeId: string): Generator<MoiraiEvent> {
  scheduler.state.enterIteration(nodeId);
  scheduler.running.set(nodeId, runNode(scheduler, nodeId));
  prime(scheduler, nodeId);

  yield scheduler.state.enter(nodeId, NodeState.Running);
}

/** Schedule the next event of a running node, tagging the result so a race can be attributed. */
function prime(scheduler: Scheduler, nodeId: string): void {
  const generator = scheduler.running.get(nodeId);

  if (generator === undefined) return;

  scheduler.nexts.set(
    nodeId,
    generator.next().then(
      (step): LoopSignal => ({ kind: 'node', nodeId, step }),
      (error: unknown): LoopSignal => ({
        kind: 'node',
        nodeId,
        step: { done: true, value: { ok: false, message: errorMessage(error) } },
      }),
    ),
  );
}

/** Handle a finished node: record its result, then route onward or pause for an approval. */
function* settle(scheduler: Scheduler, nodeId: string, outcome: NodeOutcome): Generator<MoiraiEvent> {
  if (!outcome.ok) {
    if (outcome.message !== undefined) yield { type: EventType.Error, nodeId, message: outcome.message };

    yield scheduler.state.enter(nodeId, NodeState.Failed);
    scheduler.failed = true;
    return;
  }

  scheduler.state.setOutput(nodeId, outcome.output);
  scheduler.totalUsd += outcome.usd;

  const node = scheduler.graph.nodes.get(nodeId);

  if (node === undefined) return;

  if (node.approval?.required === true) {
    yield* requestApproval(scheduler, nodeId, node, outcome);
    return;
  }

  scheduler.succeededCount++;

  yield scheduler.state.enter(nodeId, NodeState.Succeeded);

  if (halted(scheduler)) return;

  yield* signalOutgoing(scheduler, nodeId, (edge) => decideSignal(scheduler, node, edge, outcome));
}

/** Emit the approval request and register the pending decision, or fail if there is no control. */
function* requestApproval(
  scheduler: Scheduler,
  nodeId: string,
  node: FlowNode,
  outcome: SucceededOutcome,
): Generator<MoiraiEvent> {
  const control = scheduler.context.control;

  if (control === undefined) {
    yield { type: EventType.Error, nodeId, message: `Node "${nodeId}" requires approval but no run control was provided.` };
    yield scheduler.state.enter(nodeId, NodeState.Failed);
    scheduler.failed = true;
    return;
  }

  const message = node.approval?.message ?? `Approve node "${nodeId}"?`;

  yield scheduler.state.enter(nodeId, NodeState.AwaitingApproval);
  yield { type: EventType.NodeApprovalRequest, nodeId, message, output: outcome.output };

  scheduler.pendingOutcomes.set(nodeId, outcome);
  scheduler.approvals.set(
    nodeId,
    control.requestApproval({ nodeId, message, output: outcome.output }).then(
      (decision): LoopSignal => ({ kind: 'approval', nodeId, decision }),
      (error: unknown): LoopSignal => ({
        kind: 'approval',
        nodeId,
        decision: { approved: false, reason: errorMessage(error) },
      }),
    ),
  );
}

/** Apply an approval decision: route onward when approved, else stop or follow the reject edge. */
function* resolveApproval(
  scheduler: Scheduler,
  nodeId: string,
  decision: ApprovalDecision,
): Generator<MoiraiEvent> {
  const outcome = scheduler.pendingOutcomes.get(nodeId);
  const node = scheduler.graph.nodes.get(nodeId);

  scheduler.pendingOutcomes.delete(nodeId);

  if (outcome === undefined || node === undefined) return;

  scheduler.succeededCount++;

  yield scheduler.state.enter(nodeId, NodeState.Succeeded);

  if (decision.approved) {
    if (halted(scheduler)) return;

    yield* signalOutgoing(scheduler, nodeId, (edge) => decideSignal(scheduler, node, edge, outcome));
    return;
  }

  const onReject = node.approval?.onReject ?? '';
  const rejectEdge = (scheduler.graph.outgoing.get(nodeId) ?? []).find((edge) => edge.id === onReject);

  if (rejectEdge === undefined) {
    scheduler.stopped = true;
    return;
  }

  if (halted(scheduler)) return;

  yield* signalOutgoing(scheduler, nodeId, (edge) =>
    edge.id === rejectEdge.id ? EdgeSignal.Fire : EdgeSignal.Skip,
  );
}

/** Surface a mid-node question, marking the node `AwaitingInput` and awaiting the answer. */
function* onQuestion(scheduler: Scheduler, pending: PendingQuestion): Generator<MoiraiEvent> {
  const { nodeId, prompt, options, allowFreeform } = pending.question;
  const control = scheduler.context.control;

  if (control === undefined) {
    pending.respond(null);
    return;
  }

  yield scheduler.state.enter(nodeId, NodeState.AwaitingInput);
  yield { type: EventType.NodeQuestion, nodeId, prompt, options, allowFreeform };

  scheduler.answers.set(
    nodeId,
    control.requestAnswer(pending.question).then(
      (value): LoopSignal => ({ kind: 'answer', nodeId, pending, value }),
      (): LoopSignal => ({ kind: 'answer', nodeId, pending, value: null }),
    ),
  );
}

/** Pull the next question from the bridge, tagged for the race (`null` once the stream ends). */
function primeQuestion(questions: AsyncIterator<PendingQuestion>): Promise<LoopSignal> {
  return questions.next().then(
    (result): LoopSignal => ({ kind: 'question', pending: result.done === true ? null : result.value }),
    (): LoopSignal => ({ kind: 'question', pending: null }),
  );
}

/** Assign a signal to every outgoing edge, then let each target react to it. */
function* signalOutgoing(
  scheduler: Scheduler,
  sourceId: string,
  decide: (edge: Edge) => EdgeSignal,
): Generator<MoiraiEvent> {
  const edges = scheduler.graph.outgoing.get(sourceId) ?? [];

  for (const edge of edges) scheduler.signals.set(edge.id, decide(edge));

  for (const edge of edges) yield* react(scheduler, edge);
}

/** Decide whether an outgoing edge fires: router choice, edge condition, or unconditional. */
function decideSignal(
  scheduler: Scheduler,
  node: FlowNode,
  edge: Edge,
  outcome: SucceededOutcome,
): EdgeSignal {
  if (node.type === NodeType.Router) {
    return (outcome.routerNext ?? []).includes(edge.to) ? EdgeSignal.Fire : EdgeSignal.Skip;
  }

  if (edge.kind === EdgeKind.Conditional) {
    const holds = evaluateCondition(edge.when ?? '', scheduler.state.conditionContext(node.id));
    return holds ? EdgeSignal.Fire : EdgeSignal.Skip;
  }

  return EdgeSignal.Fire;
}

/** Route a freshly signaled edge to a forward-join check or a loop re-arm check. */
function* react(scheduler: Scheduler, edge: Edge): Generator<MoiraiEvent> {
  if (scheduler.graph.backEdgeIds.has(edge.id)) {
    yield* maybeReArm(scheduler, edge.to);
  } else {
    yield* maybeBeginForward(scheduler, edge.to);
  }
}

/** Start or skip a node once all its forward incoming edges have signaled (the wait-all join). */
function* maybeBeginForward(scheduler: Scheduler, nodeId: string): Generator<MoiraiEvent> {
  if (halted(scheduler)) return;

  if (scheduler.state.stateOf(nodeId) !== NodeState.Pending) return;

  const incoming = forwardIncoming(scheduler.graph, nodeId);

  if (incoming.length === 0) return;

  if (!incoming.every((edge) => scheduler.signals.has(edge.id))) return;

  const fires = incoming.some((edge) => scheduler.signals.get(edge.id) === EdgeSignal.Fire);

  yield* fires ? begin(scheduler, nodeId) : skip(scheduler, nodeId);
}

/** Mark a node skipped and propagate a skip token along every outgoing edge. */
function* skip(scheduler: Scheduler, nodeId: string): Generator<MoiraiEvent> {
  yield scheduler.state.enter(nodeId, NodeState.Skipped);
  yield* signalOutgoing(scheduler, nodeId, () => EdgeSignal.Skip);
}

/** Re-run a loop header once all its back-edges have signaled and at least one fires. */
function* maybeReArm(scheduler: Scheduler, headerId: string): Generator<MoiraiEvent> {
  if (halted(scheduler)) return;

  const backEdges = (scheduler.graph.incoming.get(headerId) ?? []).filter((edge) =>
    scheduler.graph.backEdgeIds.has(edge.id),
  );

  if (!backEdges.every((edge) => scheduler.signals.has(edge.id))) return;

  if (!backEdges.some((edge) => scheduler.signals.get(edge.id) === EdgeSignal.Fire)) return;

  const node = scheduler.graph.nodes.get(headerId);

  if (node === undefined) return;

  const maxIterations = node.guards?.maxIterations ?? scheduler.context.flow.settings.maxIterations;

  if (scheduler.state.iterationOf(headerId) >= maxIterations) {
    yield {
      type: EventType.Error,
      nodeId: headerId,
      message: `Loop guard: node "${headerId}" exceeded ${maxIterations} iterations.`,
    };
    yield scheduler.state.enter(headerId, NodeState.Failed);
    scheduler.failed = true;
    return;
  }

  resetLoop(scheduler, headerId, backEdges);
  yield* begin(scheduler, headerId);
}

/** Reset every node and internal edge of the loop(s) closed by `backEdges` for a fresh iteration. */
function resetLoop(scheduler: Scheduler, headerId: string, backEdges: readonly Edge[]): void {
  const body = new Set<string>();

  for (const edge of backEdges) {
    for (const nodeId of loopBody(scheduler.graph, edge.id)) body.add(nodeId);
  }

  for (const nodeId of body) {
    if (nodeId !== headerId) scheduler.state.setState(nodeId, NodeState.Pending);
  }

  for (const edge of scheduler.graph.edges.values()) {
    if (body.has(edge.from)) scheduler.signals.delete(edge.id);
  }
}

/** Run one node through its agent's adapter; unsupported node types are not yet executable. */
async function* runNode(scheduler: Scheduler, nodeId: string): AsyncGenerator<MoiraiEvent, NodeOutcome> {
  const node = scheduler.graph.nodes.get(nodeId);

  if (node === undefined) return { ok: false, message: `Unknown node "${nodeId}".` };

  if (node.type === NodeType.Agent) {
    return yield* runAgent(scheduler, node, buildInvocationRequest(node, buildContext(scheduler)));
  }

  if (node.type === NodeType.Router) {
    return yield* runRouter(scheduler, node);
  }

  throw new ExecutionError(`Node type "${node.type}" is not yet supported by the scheduler.`);
}

/** Drive an agent or router invocation through its adapter, validating the output against schema. */
async function* runAgent(
  scheduler: Scheduler,
  node: AgentNode | RouterNode,
  request: InvocationRequest,
): AsyncGenerator<MoiraiEvent, NodeOutcome> {
  const agent = scheduler.context.agents.get(node.agent);

  if (agent === undefined) {
    return { ok: false, message: `Node "${node.id}" references undefined agent "${node.agent}".` };
  }

  const summary = yield* scheduler.getAdapter(agent.adapter).run(node.id, request, {
    resolve: { binPathOverride: agent.binPath ?? scheduler.context.config.claude.binPath },
    spawn: scheduler.context.spawn,
    signal: scheduler.context.signal,
  });

  if (summary.sessionId !== undefined) scheduler.state.setSessionId(node.id, summary.sessionId);

  if (summary.isError) return { ok: false };

  const output = summary.output ?? null;
  const errors = scheduler.validator.validate(node.outputSchema, output);

  if (errors.length > 0) {
    return { ok: false, message: `Node "${node.id}" output failed schema validation: ${errors.join('; ')}` };
  }

  return { ok: true, output, usd: summary.usd ?? 0 };
}

/** Run a router node and read its chosen successors out of the structured output. */
async function* runRouter(scheduler: Scheduler, node: RouterNode): AsyncGenerator<MoiraiEvent, NodeOutcome> {
  const outcome = yield* runAgent(scheduler, node, buildRouterInvocationRequest(node, buildContext(scheduler)));

  if (!outcome.ok) return outcome;

  return { ...outcome, routerNext: extractRouterNext(outcome.output, node) };
}

/** Validate and extract a router's `next` choice: string ids drawn from the node's candidates. */
function extractRouterNext(output: JsonValue, node: RouterNode): string[] {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) {
    throw new ExecutionError(`Router "${node.id}" must output an object with a "next" array.`);
  }

  const next = output.next;

  if (!Array.isArray(next)) throw new ExecutionError(`Router "${node.id}" output is missing a "next" array.`);

  const targets: string[] = [];

  for (const value of next) {
    if (typeof value !== 'string' || !node.candidates.includes(value)) {
      throw new ExecutionError(`Router "${node.id}" chose ${JSON.stringify(value)}, not a candidate.`);
    }

    targets.push(value);
  }

  return targets;
}

function buildContext(scheduler: Scheduler): InvocationBuildContext {
  return {
    agents: scheduler.context.agents,
    tools: scheduler.context.tools,
    config: scheduler.context.config,
    template: scheduler.state.templateContext(),
    addDirs: scheduler.context.addDirs,
    clarify: scheduler.context.clarifyLaunch,
  };
}

function halted(scheduler: Scheduler): boolean {
  return scheduler.failed || scheduler.stopped || scheduler.context.signal?.aborted === true;
}

function statusOf(scheduler: Scheduler): RunStatus {
  if (scheduler.context.signal?.aborted === true) return RunStatus.Canceled;

  if (scheduler.failed) return RunStatus.Failed;

  if (scheduler.stopped) return RunStatus.Canceled;

  return RunStatus.Succeeded;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
