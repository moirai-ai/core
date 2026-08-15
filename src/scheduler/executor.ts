import { type Adapter, type AgentDefinition } from '../agents/model.js';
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

/**
 * Executes one flow. Entry nodes start immediately; each node's forward incoming edges form a
 * wait-all join, conditional and router edges select successors, and loop back-edges re-arm their
 * header once all of them signal. Ready nodes run concurrently, their event streams merged as they
 * arrive; approval gates and mid-node questions pause a node for a decision or answer from the
 * control channel without stalling the other branches.
 */
export class Scheduler {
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

  // Running tallies and terminal flags.
  #totalUsd = 0;
  #succeededCount = 0;
  #failed = false;
  #stopped = false;

  constructor(context: ExecutionContext) {
    this.#context = context;
    this.#graph = new FlowGraph(context.flow);
    this.#state = new RunState(context.flow, { vars: context.vars, input: context.input });
    this.#getAdapter = context.getAdapter ?? defaultGetAdapter;
    this.#now = context.now ?? (() => Date.now());
  }

  /**
   * Execute a flow, streaming {@link MoiraiEvent}s and returning a {@link RunResult}. The run does
   * not begin until the returned generator is pulled.
   */
  static async *execute(context: ExecutionContext): AsyncGenerator<MoiraiEvent, RunResult> {
    return yield* new Scheduler(context).#run();
  }

  /** Run the flow to completion, streaming events and returning the run result. */
  async *#run(): AsyncGenerator<MoiraiEvent, RunResult> {
    const startedAt = this.#now();

    yield { type: EventType.RunStarted, runId: this.#context.runId, flowId: this.#context.flow.id };

    const questions = this.#context.clarify?.questions()[Symbol.asyncIterator]();
    let questionNext = questions !== undefined ? Scheduler.#primeQuestion(questions) : undefined;

    try {
      for (const entryId of this.#graph.entry) yield* this.#begin(entryId);

      while (this.#nexts.size > 0 || this.#approvals.size > 0 || this.#answers.size > 0) {
        const waits = [
          ...this.#nexts.values(),
          ...this.#approvals.values(),
          ...this.#answers.values(),
        ];

        if (questionNext !== undefined) waits.push(questionNext);

        const signal = await Promise.race(waits);

        if (signal.kind === 'question') {
          if (signal.pending === null || questions === undefined) {
            questionNext = undefined;
          } else {
            questionNext = Scheduler.#primeQuestion(questions);
            yield* this.#onQuestion(signal.pending);
          }
          continue;
        }

        if (signal.kind === 'answer') {
          this.#answers.delete(signal.nodeId);
          signal.pending.respond(signal.value);
          yield this.#state.enter(signal.nodeId, NodeState.Running);
          continue;
        }

        if (signal.kind === 'approval') {
          this.#approvals.delete(signal.nodeId);
          yield* this.#resolveApproval(signal.nodeId, signal.decision);
          continue;
        }

        if (!signal.step.done) {
          yield signal.step.value;
          this.#prime(signal.nodeId);
          continue;
        }

        this.#running.delete(signal.nodeId);
        this.#nexts.delete(signal.nodeId);
        yield* this.#settle(signal.nodeId, signal.step.value);
      }
    } catch (error) {
      yield { type: EventType.Error, message: Scheduler.#errorMessage(error) };
      this.#failed = true;
    }

    const status = this.#statusOf();
    const totals: RunTotals = {
      usd: this.#totalUsd,
      ms: this.#now() - startedAt,
      nodes: this.#succeededCount,
    };

    yield { type: EventType.RunFinished, status, totals };

    return { status, totals, outputs: this.#state.templateContext().outputs };
  }

  /** Begin running a node: advance its iteration, spawn its generator, and announce `Running`. */
  *#begin(nodeId: string): Generator<MoiraiEvent> {
    this.#state.enterIteration(nodeId);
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
        (step): LoopSignal => ({ kind: 'node', nodeId, step }),
        (error: unknown): LoopSignal => ({
          kind: 'node',
          nodeId,
          step: { done: true, value: { ok: false, message: Scheduler.#errorMessage(error) } },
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

    if (this.#halted()) return;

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
        (decision): LoopSignal => ({ kind: 'approval', nodeId, decision }),
        (error: unknown): LoopSignal => ({
          kind: 'approval',
          nodeId,
          decision: { approved: false, reason: Scheduler.#errorMessage(error) },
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
      if (this.#halted()) return;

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

    if (this.#halted()) return;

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
        (value): LoopSignal => ({ kind: 'answer', nodeId, pending, value }),
        (): LoopSignal => ({ kind: 'answer', nodeId, pending, value: null }),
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
    if (this.#halted()) return;

    if (this.#state.stateOf(nodeId) !== NodeState.Pending) return;

    const incoming = this.#graph.forwardIncoming(nodeId);

    if (incoming.length === 0) return;

    if (!incoming.every((edge) => this.#signals.has(edge.id))) return;

    const fires = incoming.some((edge) => this.#signals.get(edge.id) === EdgeSignal.Fire);

    yield* fires ? this.#begin(nodeId) : this.#skip(nodeId);
  }

  /** Mark a node skipped and propagate a skip token along every outgoing edge. */
  *#skip(nodeId: string): Generator<MoiraiEvent> {
    yield this.#state.enter(nodeId, NodeState.Skipped);
    yield* this.#signalOutgoing(nodeId, () => EdgeSignal.Skip);
  }

  /** Re-run a loop header once all its back-edges have signaled and at least one fires. */
  *#maybeReArm(headerId: string): Generator<MoiraiEvent> {
    if (this.#halted()) return;

    const backEdges = (this.#graph.incoming.get(headerId) ?? []).filter((edge) =>
      this.#graph.backEdgeIds.has(edge.id),
    );

    if (!backEdges.every((edge) => this.#signals.has(edge.id))) return;

    if (!backEdges.some((edge) => this.#signals.get(edge.id) === EdgeSignal.Fire)) return;

    const node = this.#graph.nodes.get(headerId);

    if (node === undefined) return;

    const maxIterations = node.guards?.maxIterations ?? this.#context.flow.settings.maxIterations;

    if (this.#state.iterationOf(headerId) >= maxIterations) {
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
    yield* this.#begin(headerId);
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
      return yield* this.#runAgent(node, buildInvocationRequest(node, this.#buildContext()));
    }

    if (node.type === NodeType.Router) return yield* this.#runRouter(node);

    throw new ExecutionError(`Node type "${node.type}" is not yet supported by the scheduler.`);
  }

  /** Drive an agent or router invocation through its adapter, validating the output against schema. */
  async *#runAgent(
    node: AgentNode | RouterNode,
    request: InvocationRequest,
  ): AsyncGenerator<MoiraiEvent, NodeOutcome> {
    const agent = this.#context.agents.get(node.agent);

    if (agent === undefined) {
      return {
        ok: false,
        message: `Node "${node.id}" references undefined agent "${node.agent}".`,
      };
    }

    const summary = yield* this.#getAdapter(agent.adapter).run(node.id, request, {
      resolve: { binPathOverride: agent.binPath ?? this.#context.config.claude.binPath },
      spawn: this.#context.spawn,
      signal: this.#context.signal,
    });

    if (summary.sessionId !== undefined) this.#state.setSessionId(node.id, summary.sessionId);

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
      buildRouterInvocationRequest(node, this.#buildContext()),
    );

    if (!outcome.ok) return outcome;

    return { ...outcome, routerNext: Scheduler.#extractRouterNext(outcome.output, node) };
  }

  #buildContext(): InvocationBuildContext {
    return {
      agents: this.#context.agents,
      tools: this.#context.tools,
      config: this.#context.config,
      template: this.#state.templateContext(),
      addDirs: this.#context.addDirs,
      clarify: this.#context.clarifyLaunch,
    };
  }

  #halted(): boolean {
    return this.#failed || this.#stopped || this.#context.signal?.aborted === true;
  }

  #statusOf(): RunStatus {
    if (this.#context.signal?.aborted === true) return RunStatus.Canceled;

    if (this.#failed) return RunStatus.Failed;

    if (this.#stopped) return RunStatus.Canceled;

    return RunStatus.Succeeded;
  }

  /** Pull the next question from the bridge, tagged for the race (`null` once the stream ends). */
  static #primeQuestion(questions: AsyncIterator<PendingQuestion>): Promise<LoopSignal> {
    return questions.next().then(
      (result): LoopSignal => ({
        kind: 'question',
        pending: result.done === true ? null : result.value,
      }),
      (): LoopSignal => ({ kind: 'question', pending: null }),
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

  static #errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
