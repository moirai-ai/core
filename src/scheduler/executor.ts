import { type Adapter, type AgentDefinition } from '../agents/model.js';
import { resolveAgentId } from '../agents/resolve.js';
import { type MoiraiConfig, type VarValue } from '../config/model.js';
import {
  type AgentNode,
  type Edge,
  EdgeKind,
  type Flow,
  type FlowNode,
  NodeType,
  type RouterNode,
} from '../flows/model.js';
import { type PauseSnapshot, type RunSnapshot, SNAPSHOT_VERSION } from '../history/model.js';
import { type RunStore } from '../history/store.js';
import { evaluateCondition } from '../routing/condition.js';
import { type CliAdapter, type InvocationRequest } from '../runner/adapter.js';
import { type Spawner } from '../runner/process.js';
import { getAdapter as defaultGetAdapter } from '../runner/registry.js';
import {
  EdgeSignal,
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
  type PendingPause,
  type PendingQuestion,
  type RunControl,
} from './control.js';
import { ExecutionError } from './execution-error.js';
import { FlowGraph } from './graph.js';
import { OutputValidator } from './output.js';
import { RunState } from './state.js';

/** Everything needed to execute one flow: the graph, registries, run input, and injectable IO. */
export interface ExecutionContext {
  flow: Flow;
  config: MoiraiConfig;
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
  runId: string;
  input?: JsonValue;
  vars?: Record<string, VarValue>;
  /** A checkpoint to pick the run up from, instead of starting it at its entry nodes. */
  snapshot?: RunSnapshot;
  /**
   * Opens where the run's events and checkpoints are recorded; without it the run keeps no history.
   * Opened when the run starts and closed when it ends, so a run that is never started — or one
   * whose flow turns out to be unrunnable — holds no file open.
   */
  openStore?: () => Promise<RunStore>;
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

/** The result of running one node: its output (on success) or a reason (on failure). */
type SucceededOutcome = { ok: true; output: JsonValue; usd: number; routerNext?: string[] };
type NodeOutcome = SucceededOutcome | { ok: false; message?: string };

/** A resolved wait in the scheduler's race, tagged so the loop can attribute and dispatch it. */
type LoopSignal =
  | { kind: SignalKind.Node; nodeId: string; step: IteratorResult<MoiraiEvent, NodeOutcome> }
  | { kind: SignalKind.Approval; nodeId: string; decision: ApprovalDecision }
  | { kind: SignalKind.Question; pending: PendingQuestion | null }
  | { kind: SignalKind.Answer; nodeId: string; pending: PendingQuestion; value: JsonValue }
  | { kind: SignalKind.Pause; pending: PendingPause | null }
  | { kind: SignalKind.Resume; pause: PendingPause; reason: string };

/** Discriminates the waits merged into the scheduler's race. */
enum SignalKind {
  Node = 'node',
  Approval = 'approval',
  Question = 'question',
  Answer = 'answer',
  Pause = 'pause',
  Resume = 'resume',
}

/**
 * Executes one flow. Entry nodes start immediately; each node's forward incoming edges form a
 * wait-all join, conditional and router edges select successors, and loop back-edges re-arm their
 * header once all of them signal. Ready nodes run concurrently, their event streams merged as they
 * arrive; approval gates and mid-node questions pause a node for a decision or answer from the
 * control channel without stalling the other branches.
 *
 * A pause holds a single node, or the whole run when it names none: the held node is dropped from
 * the race and its pending starts are kept back, while every other branch keeps running. The node
 * itself is left alone — its process keeps going, but nothing pulls its stream, so its events are
 * delivered in order once the pause is lifted.
 */
export class Scheduler {
  /** The events after which the run has reached a state worth checkpointing. */
  static readonly #CHECKPOINTED_EVENTS = new Set([
    EventType.NodeStateChanged,
    EventType.NodeSession,
    EventType.RunPaused,
    EventType.RunResumed,
    EventType.RunFinished,
  ]);

  // Inputs and resolved dependencies.
  readonly #context: ExecutionContext;
  readonly #graph: FlowGraph;
  readonly #state: RunState;
  readonly #getAdapter: (id: Adapter) => CliAdapter;
  readonly #now: () => number;
  readonly #validator = new OutputValidator();

  // The concurrent race: edge signals, in-flight nodes, and pending decisions/answers.
  readonly #signals = new Map<string, EdgeSignal>();
  readonly #running = new Map<string, AsyncGenerator<MoiraiEvent, NodeOutcome>>();
  readonly #nexts = new Map<string, Promise<LoopSignal>>();
  readonly #approvals = new Map<string, Promise<LoopSignal>>();
  readonly #answers = new Map<string, Promise<LoopSignal>>();
  readonly #pendingOutcomes = new Map<string, SucceededOutcome>();

  // The pauses in force, the resumes that lift them, and the node starts they hold back.
  readonly #nodePauses = new Map<string, PendingPause>();
  readonly #resumeWaits = new Map<PendingPause, Promise<LoopSignal>>();
  readonly #deferredStarts = new Set<string>();
  readonly #pauseStream: AsyncIterator<PendingPause> | undefined;
  #runPause: PendingPause | undefined;
  #pauseWait: Promise<LoopSignal> | undefined;

  // Running tallies and terminal flags; a resumed run carries the ones it had already run up.
  readonly #elapsedBefore: number;
  #startedAt = 0;
  #totalUsd: number;
  #succeededCount: number;
  #failed = false;
  #stopped = false;

  constructor(context: ExecutionContext) {
    const { snapshot } = context;

    this.#context = context;
    this.#graph = new FlowGraph(context.flow);
    this.#state =
      snapshot === undefined
        ? new RunState(context.flow, { vars: context.vars, input: context.input })
        : RunState.restore(context.flow, snapshot);
    this.#getAdapter = context.getAdapter ?? defaultGetAdapter;
    this.#now = context.now ?? (() => Date.now());
    this.#pauseStream = context.control?.watchPauses?.()[Symbol.asyncIterator]();
    this.#elapsedBefore = snapshot?.totals.ms ?? 0;
    this.#totalUsd = snapshot?.totals.usd ?? 0;
    this.#succeededCount = snapshot?.totals.nodes ?? 0;

    for (const [edgeId, signal] of Object.entries(snapshot?.signals ?? {})) {
      this.#signals.set(edgeId, signal);
    }

    this.#watchPauses();
  }

  /**
   * Execute a flow, streaming {@link MoiraiEvent}s and returning a {@link RunResult}. The run does
   * not begin until the returned generator is pulled.
   */
  static async *execute(context: ExecutionContext): AsyncGenerator<MoiraiEvent, RunResult> {
    const scheduler = new Scheduler(context);

    return yield* scheduler.#record(scheduler.#run());
  }

  /**
   * Mirror a run into its store on the way out: each event is logged before the caller sees it, and
   * the ones that leave the run in a new state are followed by a checkpoint.
   */
  async *#record(
    events: AsyncGenerator<MoiraiEvent, RunResult>,
  ): AsyncGenerator<MoiraiEvent, RunResult> {
    const store = await this.#context.openStore?.();

    if (store === undefined) return yield* events;

    try {
      let step = await events.next();

      while (!step.done) {
        await store.append(step.value);

        if (Scheduler.#CHECKPOINTED_EVENTS.has(step.value.type)) await store.save(this.#snapshot());

        yield step.value;

        step = await events.next();
      }

      return step.value;
    } finally {
      await store.close();
    }
  }

  /** The run as it stands: what a resumed run is rebuilt from. */
  #snapshot(): RunSnapshot {
    return {
      version: SNAPSHOT_VERSION,
      runId: this.#context.runId,
      flowId: this.#context.flow.id,
      signals: Object.fromEntries(this.#signals),
      pauses: this.#pauseSnapshots(),
      totals: {
        usd: this.#totalUsd,
        ms: this.#elapsed(),
        nodes: this.#succeededCount,
      },
      ...this.#state.snapshot(),
    };
  }

  /** The pauses in force, the run-wide one first, as a checkpoint records them. */
  #pauseSnapshots(): PauseSnapshot[] {
    const pauses: PauseSnapshot[] = [];

    if (this.#runPause !== undefined) pauses.push({ reason: this.#runPause.reason });

    for (const [nodeId, pause] of this.#nodePauses) pauses.push({ nodeId, reason: pause.reason });

    return pauses;
  }

  /**
   * Take from a running node's event whatever the run-state has to remember — its session, which a
   * checkpoint needs while the node is still in flight, not only once it ends.
   */
  #observe(event: MoiraiEvent): void {
    if (event.type !== EventType.NodeSession) return;

    this.#state.setActiveSession(event.nodeId, event.sessionId);
  }

  #elapsed(): number {
    return this.#elapsedBefore + (this.#now() - this.#startedAt);
  }

  /** Run the flow to completion, streaming events and returning the run result. */
  async *#run(): AsyncGenerator<MoiraiEvent, RunResult> {
    this.#startedAt = this.#now();

    yield { type: EventType.RunStarted, runId: this.#context.runId, flowId: this.#context.flow.id };

    const questions = this.#context.clarify?.watchQuestions()[Symbol.asyncIterator]();
    let questionNext = questions !== undefined ? Scheduler.#primeQuestion(questions) : undefined;

    try {
      if (this.#context.snapshot === undefined) {
        for (const entryId of this.#graph.entry) yield* this.#beginIteration(entryId);
      } else {
        yield* this.#pickUpCheckpoint();
      }

      while (this.#hasPendingWork()) {
        const waits = [...this.#resumeWaits.values()];

        if (this.#pauseWait) waits.push(this.#pauseWait);

        if (questionNext) waits.push(questionNext);

        for (const [nodeId, wait] of [...this.#approvals, ...this.#answers, ...this.#nexts]) {
          if (!this.#isPaused(nodeId)) waits.push(wait);
        }

        const signal = await Promise.race(waits);

        // A wait that resolved just as its node was paused stays in its map, unhandled until the
        // pause lifts, so nothing acts on a held node.
        if ('nodeId' in signal && this.#isPaused(signal.nodeId)) continue;

        switch (signal.kind) {
          case SignalKind.Pause: {
            if (signal.pending === null) {
              this.#pauseWait = undefined;
              continue;
            }

            this.#watchPauses();

            yield {
              type: EventType.RunPaused,
              nodeId: signal.pending.nodeId,
              reason: signal.pending.reason,
            };
            continue;
          }

          case SignalKind.Resume: {
            yield* this.#lift(signal.pause, signal.reason);
            continue;
          }

          case SignalKind.Question: {
            if (signal.pending === null || questions === undefined) {
              questionNext = undefined;
            } else {
              questionNext = Scheduler.#primeQuestion(questions);
              yield* this.#onQuestion(signal.pending);
            }
            continue;
          }

          case SignalKind.Answer: {
            this.#answers.delete(signal.nodeId);
            this.#state.setAnswer(signal.nodeId, signal.value);
            signal.pending.respond(signal.value);
            yield this.#state.enter(signal.nodeId, NodeState.Running);
            continue;
          }

          case SignalKind.Approval: {
            this.#approvals.delete(signal.nodeId);
            yield* this.#resolveApproval(signal.nodeId, signal.decision);
            continue;
          }

          case SignalKind.Node: {
            if (!signal.step.done) {
              this.#observe(signal.step.value);

              yield signal.step.value;
              this.#prime(signal.nodeId);
              continue;
            }

            this.#running.delete(signal.nodeId);
            this.#nexts.delete(signal.nodeId);
            yield* this.#settle(signal.nodeId, signal.step.value);
            continue;
          }

          default: {
            throw new ExecutionError(`Unhandled loop signal: ${JSON.stringify(signal)}.`);
          }
        }
      }
    } catch (error) {
      yield { type: EventType.Error, message: Scheduler.#describeError(error) };
      this.#failed = true;
    }

    const status = this.#resolveStatus();
    const totals: RunTotals = {
      usd: this.#totalUsd,
      ms: this.#elapsed(),
      nodes: this.#succeededCount,
    };

    yield { type: EventType.RunFinished, status, totals };

    return { status, totals, outputs: this.#state.templateContext().outputs };
  }

  /** Whether the run still owes work: in-flight nodes, pending decisions, held starts, or pauses. */
  #hasPendingWork(): boolean {
    return (
      this.#nexts.size > 0 ||
      this.#approvals.size > 0 ||
      this.#answers.size > 0 ||
      this.#deferredStarts.size > 0 ||
      this.#resumeWaits.size > 0
    );
  }

  /** Whether a node is held, either by a pause of its own or by one over the whole run. */
  #isPaused(nodeId: string): boolean {
    return !!this.#runPause || this.#nodePauses.has(nodeId);
  }

  /** Pull the next pause off the control channel, holding it as soon as it is raised. */
  #watchPauses(): void {
    const stream = this.#pauseStream;

    if (stream === undefined) return;

    this.#pauseWait = stream.next().then(
      (result): LoopSignal => {
        const pending = result.done === true ? null : result.value;

        if (pending) this.#hold(pending);

        return { kind: SignalKind.Pause, pending };
      },
      (): LoopSignal => ({ kind: SignalKind.Pause, pending: null }),
    );
  }

  /** Record a raised pause and wait for the resume that lifts it, tagged for the race. */
  #hold(pause: PendingPause): void {
    if (pause.nodeId === undefined) {
      this.#runPause = pause;
    } else {
      this.#nodePauses.set(pause.nodeId, pause);
    }

    this.#resumeWaits.set(
      pause,
      pause.resumed.then(
        (reason): LoopSignal => ({ kind: SignalKind.Resume, pause, reason }),
        (error: unknown): LoopSignal => ({
          kind: SignalKind.Resume,
          pause,
          reason: Scheduler.#describeError(error),
        }),
      ),
    );
  }

  /** Lift a pause: drop it, announce the resume, and release the starts it no longer holds back. */
  *#lift(pause: PendingPause, reason: string): Generator<MoiraiEvent> {
    this.#resumeWaits.delete(pause);

    if (pause.nodeId === undefined) {
      this.#runPause = undefined;
    } else if (this.#nodePauses.get(pause.nodeId) === pause) {
      this.#nodePauses.delete(pause.nodeId);
    }

    yield { type: EventType.RunResumed, nodeId: pause.nodeId, reason };

    if (this.#isHalted()) {
      this.#deferredStarts.clear();
      return;
    }

    yield* this.#releaseDeferredStarts();
  }

  /** Begin the nodes no pause holds back any more, in the order they became ready. */
  *#releaseDeferredStarts(): Generator<MoiraiEvent> {
    for (const nodeId of this.#deferredStarts) {
      if (this.#isPaused(nodeId)) continue;

      this.#deferredStarts.delete(nodeId);

      yield* this.#begin(nodeId);
    }
  }

  /**
   * Pick a checkpointed run back up: re-enter what it left unfinished, re-announce the approvals it
   * was waiting on, and re-check the nodes whose turn the restored edge signals say has come.
   */
  *#pickUpCheckpoint(): Generator<MoiraiEvent> {
    for (const [nodeId, node] of this.#graph.nodes) {
      const state = this.#state.getState(nodeId);

      if (
        state === NodeState.Running ||
        state === NodeState.AwaitingInput ||
        state === NodeState.Ready
      ) {
        yield* this.#begin(nodeId);
        continue;
      }

      if (state === NodeState.AwaitingApproval) {
        const output = this.#state.getOutput(nodeId) ?? null;

        yield* this.#requestApproval(nodeId, node, { ok: true, output, usd: 0 });
        continue;
      }

      if (state !== NodeState.Pending) continue;

      if (this.#graph.entry.includes(nodeId)) {
        yield* this.#beginIteration(nodeId);
        continue;
      }

      yield* this.#maybeBeginForward(nodeId);
      yield* this.#maybeReArm(nodeId);
    }
  }

  /** Begin a node's next iteration. */
  *#beginIteration(nodeId: string): Generator<MoiraiEvent> {
    this.#state.enterIteration(nodeId);

    yield* this.#begin(nodeId);
  }

  /**
   * Start a node in the iteration it already stands in, announcing `Running` — or, when a pause
   * holds it, announce it `Ready` and keep the start back until that pause lifts. A run that is
   * already over — canceled before it was even started, or failed elsewhere — starts nothing.
   */
  *#begin(nodeId: string): Generator<MoiraiEvent> {
    if (this.#isHalted()) return;

    if (this.#isPaused(nodeId)) {
      if (this.#deferredStarts.has(nodeId)) return;

      this.#deferredStarts.add(nodeId);

      yield this.#state.enter(nodeId, NodeState.Ready);
      return;
    }

    this.#running.set(nodeId, this.#runNode(nodeId));
    this.#prime(nodeId);

    yield this.#state.enter(nodeId, NodeState.Running);
  }

  /** Schedule the next event of a running node, tagging the result so a race can be attributed. */
  #prime(nodeId: string): void {
    const generator = this.#running.get(nodeId);

    if (generator === undefined) return;

    this.#nexts.set(
      nodeId,
      generator.next().then(
        (step): LoopSignal => ({ kind: SignalKind.Node, nodeId, step }),
        (error: unknown): LoopSignal => ({
          kind: SignalKind.Node,
          nodeId,
          step: { done: true, value: { ok: false, message: Scheduler.#describeError(error) } },
        }),
      ),
    );
  }

  /** Handle a finished node: record its result, then route onward or pause for an approval. */
  *#settle(nodeId: string, outcome: NodeOutcome): Generator<MoiraiEvent> {
    if (!outcome.ok) {
      if (outcome.message !== undefined) {
        yield { type: EventType.Error, nodeId, message: outcome.message };
      }

      yield this.#state.enter(nodeId, NodeState.Failed);
      this.#failed = true;
      return;
    }

    this.#state.setOutput(nodeId, outcome.output);
    this.#totalUsd += outcome.usd;

    const node = this.#graph.nodes.get(nodeId);

    if (node === undefined) return;

    if (node.approval?.required === true) {
      yield* this.#requestApproval(nodeId, node, outcome);
      return;
    }

    this.#succeededCount++;

    yield this.#state.enter(nodeId, NodeState.Succeeded);

    if (this.#isHalted()) return;

    yield* this.#signalOutgoing(nodeId, (edge) => this.#decideSignal(node, edge, outcome));
  }

  /** Emit the approval request and register the pending decision, or fail if there is no control. */
  *#requestApproval(
    nodeId: string,
    node: FlowNode,
    outcome: SucceededOutcome,
  ): Generator<MoiraiEvent> {
    const control = this.#context.control;

    if (control === undefined) {
      yield {
        type: EventType.Error,
        nodeId,
        message: `Node "${nodeId}" requires approval but no run control was provided.`,
      };
      yield this.#state.enter(nodeId, NodeState.Failed);
      this.#failed = true;
      return;
    }

    const message = node.approval?.message ?? `Approve node "${nodeId}"?`;

    yield this.#state.enter(nodeId, NodeState.AwaitingApproval);
    yield { type: EventType.NodeApprovalRequest, nodeId, message, output: outcome.output };

    this.#pendingOutcomes.set(nodeId, outcome);
    this.#approvals.set(
      nodeId,
      control.requestApproval({ nodeId, message, output: outcome.output }).then(
        (decision): LoopSignal => ({ kind: SignalKind.Approval, nodeId, decision }),
        (error: unknown): LoopSignal => ({
          kind: SignalKind.Approval,
          nodeId,
          decision: { approved: false, reason: Scheduler.#describeError(error) },
        }),
      ),
    );
  }

  /** Apply an approval decision: route onward when approved, else stop or follow the reject edge. */
  *#resolveApproval(nodeId: string, decision: ApprovalDecision): Generator<MoiraiEvent> {
    const outcome = this.#pendingOutcomes.get(nodeId);
    const node = this.#graph.nodes.get(nodeId);

    this.#pendingOutcomes.delete(nodeId);

    if (outcome === undefined || node === undefined) return;

    this.#succeededCount++;

    yield this.#state.enter(nodeId, NodeState.Succeeded);

    if (decision.approved) {
      if (this.#isHalted()) return;

      yield* this.#signalOutgoing(nodeId, (edge) => this.#decideSignal(node, edge, outcome));
      return;
    }

    const onReject = node.approval?.onReject ?? '';
    const rejectEdge = (this.#graph.outgoing.get(nodeId) ?? []).find(
      (edge) => edge.id === onReject,
    );

    if (rejectEdge === undefined) {
      this.#stopped = true;
      return;
    }

    if (this.#isHalted()) return;

    yield* this.#signalOutgoing(nodeId, (edge) =>
      edge.id === rejectEdge.id ? EdgeSignal.Fire : EdgeSignal.Skip,
    );
  }

  /** Surface a mid-node question, marking the node `AwaitingInput` and awaiting the answer. */
  *#onQuestion(pending: PendingQuestion): Generator<MoiraiEvent> {
    const { nodeId, prompt, options, allowFreeform } = pending.question;
    const control = this.#context.control;

    if (control === undefined) {
      pending.respond(null);
      return;
    }

    yield this.#state.enter(nodeId, NodeState.AwaitingInput);
    yield { type: EventType.NodeQuestion, nodeId, prompt, options, allowFreeform };

    this.#answers.set(
      nodeId,
      control.requestAnswer(pending.question).then(
        (value): LoopSignal => ({ kind: SignalKind.Answer, nodeId, pending, value }),
        (): LoopSignal => ({ kind: SignalKind.Answer, nodeId, pending, value: null }),
      ),
    );
  }

  /** Assign a signal to every outgoing edge, then let each target react to it. */
  *#signalOutgoing(sourceId: string, decide: (edge: Edge) => EdgeSignal): Generator<MoiraiEvent> {
    const edges = this.#graph.outgoing.get(sourceId) ?? [];

    for (const edge of edges) this.#signals.set(edge.id, decide(edge));

    for (const edge of edges) yield* this.#react(edge);
  }

  /** Decide whether an outgoing edge fires: router choice, edge condition, or unconditional. */
  #decideSignal(node: FlowNode, edge: Edge, outcome: SucceededOutcome): EdgeSignal {
    if (node.type === NodeType.Router) {
      return (outcome.routerNext ?? []).includes(edge.to) ? EdgeSignal.Fire : EdgeSignal.Skip;
    }

    if (edge.kind === EdgeKind.Conditional) {
      const holds = evaluateCondition(edge.when ?? '', this.#state.conditionContext(node.id));
      return holds ? EdgeSignal.Fire : EdgeSignal.Skip;
    }

    return EdgeSignal.Fire;
  }

  /** Route a freshly signaled edge to a forward-join check or a loop re-arm check. */
  *#react(edge: Edge): Generator<MoiraiEvent> {
    if (this.#graph.backEdgeIds.has(edge.id)) {
      yield* this.#maybeReArm(edge.to);
    } else {
      yield* this.#maybeBeginForward(edge.to);
    }
  }

  /** Start or skip a node once all its forward incoming edges have signaled (the wait-all join). */
  *#maybeBeginForward(nodeId: string): Generator<MoiraiEvent> {
    if (this.#isHalted()) return;

    if (this.#state.getState(nodeId) !== NodeState.Pending) return;

    const incoming = this.#graph.forwardIncoming(nodeId);

    if (incoming.length === 0) return;

    if (!incoming.every((edge) => this.#signals.has(edge.id))) return;

    const fires = incoming.some((edge) => this.#signals.get(edge.id) === EdgeSignal.Fire);

    yield* fires ? this.#beginIteration(nodeId) : this.#skip(nodeId);
  }

  /** Mark a node skipped and propagate a skip token along every outgoing edge. */
  *#skip(nodeId: string): Generator<MoiraiEvent> {
    yield this.#state.enter(nodeId, NodeState.Skipped);
    yield* this.#signalOutgoing(nodeId, () => EdgeSignal.Skip);
  }

  /** Re-run a loop header once all its back-edges have signaled and at least one fires. */
  *#maybeReArm(headerId: string): Generator<MoiraiEvent> {
    if (this.#isHalted()) return;

    const backEdges = (this.#graph.incoming.get(headerId) ?? []).filter((edge) =>
      this.#graph.backEdgeIds.has(edge.id),
    );

    if (!backEdges.every((edge) => this.#signals.has(edge.id))) return;

    if (!backEdges.some((edge) => this.#signals.get(edge.id) === EdgeSignal.Fire)) return;

    const node = this.#graph.nodes.get(headerId);

    if (node === undefined) return;

    const maxIterations = node.guards?.maxIterations ?? this.#context.flow.settings.maxIterations;

    if (this.#state.getIteration(headerId) >= maxIterations) {
      yield {
        type: EventType.Error,
        nodeId: headerId,
        message: `Loop guard: node "${headerId}" exceeded ${maxIterations} iterations.`,
      };
      yield this.#state.enter(headerId, NodeState.Failed);
      this.#failed = true;
      return;
    }

    this.#resetLoop(headerId, backEdges);
    yield* this.#beginIteration(headerId);
  }

  /** Reset every node and internal edge of the loop(s) closed by `backEdges` for a fresh iteration. */
  #resetLoop(headerId: string, backEdges: readonly Edge[]): void {
    const body = new Set<string>();

    for (const edge of backEdges) {
      for (const nodeId of this.#graph.loopBody(edge.id)) body.add(nodeId);
    }

    for (const nodeId of body) {
      if (nodeId !== headerId) this.#state.setState(nodeId, NodeState.Pending);
    }

    for (const edge of this.#graph.edges.values()) {
      if (body.has(edge.from)) this.#signals.delete(edge.id);
    }
  }

  /** Run one node through its agent's adapter; unsupported node types are not yet executable. */
  async *#runNode(nodeId: string): AsyncGenerator<MoiraiEvent, NodeOutcome> {
    const node = this.#graph.nodes.get(nodeId);

    if (node === undefined) return { ok: false, message: `Unknown node "${nodeId}".` };

    if (node.type === NodeType.Agent) {
      return yield* this.#runAgent(node, buildInvocationRequest(node, this.#buildContext(node)));
    }

    if (node.type === NodeType.Router) return yield* this.#runRouter(node);

    throw new ExecutionError(`Node type "${node.type}" is not yet supported by the scheduler.`);
  }

  /** Drive an agent or router invocation through its adapter, validating the output against schema. */
  async *#runAgent(
    node: AgentNode | RouterNode,
    request: InvocationRequest,
  ): AsyncGenerator<MoiraiEvent, NodeOutcome> {
    const agentId = resolveAgentId(node, this.#context.config);
    const agent = this.#context.agents.get(agentId);

    if (agent === undefined) {
      return {
        ok: false,
        message: `Node "${node.id}" references undefined agent "${agentId}".`,
      };
    }

    const summary = yield* this.#getAdapter(agent.adapter).run(node.id, request, {
      resolve: { binPathOverride: agent.binPath ?? this.#context.config.claude.binPath },
      spawn: this.#context.spawn,
      signal: this.#context.signal,
    });

    if (summary.sessionId !== undefined) this.#state.setActiveSession(node.id, summary.sessionId);

    if (summary.isError) return { ok: false };

    const output = summary.output ?? null;
    const errors = this.#validator.validate(node.outputSchema, output);

    if (errors.length > 0) {
      return {
        ok: false,
        message: `Node "${node.id}" output failed schema validation: ${errors.join('; ')}`,
      };
    }

    return { ok: true, output, usd: summary.usd ?? 0 };
  }

  /** Run a router node and read its chosen successors out of the structured output. */
  async *#runRouter(node: RouterNode): AsyncGenerator<MoiraiEvent, NodeOutcome> {
    const outcome = yield* this.#runAgent(
      node,
      buildRouterInvocationRequest(node, this.#buildContext(node)),
    );

    if (!outcome.ok) return outcome;

    return { ...outcome, routerNext: Scheduler.#extractRouterNext(outcome.output, node) };
  }

  /**
   * The session a node is to continue: the one it was interrupted in when it is being re-entered,
   * or its last one when the node keeps its context. A node that simply runs again — the usual
   * case, and every iteration of a loop — continues nothing.
   */
  #resolveSessionId(node: AgentNode | RouterNode): string | undefined {
    const active = this.#state.getActiveSession(node.id);

    if (active !== undefined) return active;

    if (node.type !== NodeType.Agent || !node.keepContext) return undefined;

    return this.#state.getLastSession(node.id);
  }

  #buildContext(node: AgentNode | RouterNode): InvocationBuildContext {
    return {
      agents: this.#context.agents,
      tools: this.#context.tools,
      config: this.#context.config,
      template: this.#state.templateContext(),
      sessionId: this.#resolveSessionId(node),
      addDirs: this.#context.addDirs,
      clarify: this.#context.clarifyLaunch,
    };
  }

  #isHalted(): boolean {
    return this.#failed || this.#stopped || this.#context.signal?.aborted === true;
  }

  #resolveStatus(): RunStatus {
    if (this.#context.signal?.aborted === true) return RunStatus.Canceled;

    if (this.#failed) return RunStatus.Failed;

    if (this.#stopped) return RunStatus.Canceled;

    return RunStatus.Succeeded;
  }

  /** Pull the next question from the bridge, tagged for the race (`null` once the stream ends). */
  static #primeQuestion(questions: AsyncIterator<PendingQuestion>): Promise<LoopSignal> {
    return questions.next().then(
      (result): LoopSignal => ({
        kind: SignalKind.Question,
        pending: result.done === true ? null : result.value,
      }),
      (): LoopSignal => ({ kind: SignalKind.Question, pending: null }),
    );
  }

  /** Validate and extract a router's `next` choice: string ids drawn from the node's candidates. */
  static #extractRouterNext(output: JsonValue, node: RouterNode): string[] {
    if (output === null || typeof output !== 'object' || Array.isArray(output)) {
      throw new ExecutionError(`Router "${node.id}" must output an object with a "next" array.`);
    }

    const next = output.next;

    if (!Array.isArray(next)) {
      throw new ExecutionError(`Router "${node.id}" output is missing a "next" array.`);
    }

    const targets: string[] = [];

    for (const value of next) {
      if (typeof value !== 'string' || !node.candidates.includes(value)) {
        throw new ExecutionError(
          `Router "${node.id}" chose ${JSON.stringify(value)}, not a candidate.`,
        );
      }

      targets.push(value);
    }

    return targets;
  }

  static #describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
