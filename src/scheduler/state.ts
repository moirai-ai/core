import { type VarValue } from '../config/model.js';
import { type Flow } from '../flows/model.js';
import { type NodeSnapshot, type RunSnapshot } from '../history/model.js';
import { type ConditionContext } from '../routing/model.js';
import { EventType, type JsonValue, type MoiraiEvent, NodeState } from '../runs/model.js';
import { type TemplateContext } from '../templating/render.js';

/** Values seeding a run's initial state: resolved global vars and the optional run input. */
export interface RunStateOptions {
  vars?: Record<string, VarValue>;
  input?: JsonValue;
}

/**
 * The mutable state of a single run: each node's structured output, lifecycle state, iteration
 * count, and resumable session id, alongside the run-wide vars and input. Every node starts
 * `Pending`; the scheduler drives transitions and reads back the template and condition contexts
 * that downstream prompts and edge conditions resolve against.
 */
export class RunState {
  static readonly #TERMINAL_STATES = new Set([
    NodeState.Succeeded,
    NodeState.Failed,
    NodeState.Skipped,
    NodeState.Canceled,
  ]);

  // Run-wide inputs, fixed for the run.
  readonly vars: Record<string, VarValue>;
  readonly input?: JsonValue;

  // Per-node run state, keyed by node id.
  readonly #outputs = new Map<string, JsonValue>();
  readonly #answers = new Map<string, JsonValue>();
  readonly #states = new Map<string, NodeState>();
  readonly #iterations = new Map<string, number>();

  // Adapter sessions: the one a node runs in now, the one its last finished run used, and every
  // session the run has created — what tearing the run down has to clean up.
  readonly #activeSessions = new Map<string, string>();
  readonly #lastSessions = new Map<string, string>();
  readonly #sessionLog = new Set<string>();

  constructor(flow: Flow, options: RunStateOptions = {}) {
    this.vars = options.vars ?? {};
    this.input = options.input;

    for (const node of flow.nodes) {
      this.#states.set(node.id, NodeState.Pending);
      this.#iterations.set(node.id, 0);
    }
  }

  /**
   * Rebuild the state of a checkpointed run. Nodes the flow no longer declares are dropped, so a
   * flow edited between runs resumes with the nodes it has now.
   */
  static restore(flow: Flow, snapshot: RunSnapshot): RunState {
    const state = new RunState(flow, { vars: snapshot.vars, input: snapshot.input });

    for (const [nodeId, node] of Object.entries(snapshot.nodes)) {
      if (!state.#states.has(nodeId)) continue;

      const { output, answer, activeSessionId, lastSessionId } = node;

      state.#states.set(nodeId, node.state);
      state.#iterations.set(nodeId, node.iteration);

      if (output !== undefined) state.#outputs.set(nodeId, output);

      if (answer !== undefined) state.#answers.set(nodeId, answer);

      if (activeSessionId) state.#activeSessions.set(nodeId, activeSessionId);

      if (lastSessionId) state.#lastSessions.set(nodeId, lastSessionId);
    }

    for (const sessionId of snapshot.sessions) state.#sessionLog.add(sessionId);

    return state;
  }

  /** The part of a checkpoint this state owns: the run inputs, every node, and its sessions. */
  snapshot(): Pick<RunSnapshot, 'vars' | 'input' | 'nodes' | 'sessions'> {
    const nodes: Record<string, NodeSnapshot> = {};

    for (const [nodeId, state] of this.#states) {
      nodes[nodeId] = {
        state,
        iteration: this.getIteration(nodeId),
        output: this.#outputs.get(nodeId),
        answer: this.#answers.get(nodeId),
        activeSessionId: this.#activeSessions.get(nodeId),
        lastSessionId: this.#lastSessions.get(nodeId),
      };
    }

    return { vars: this.vars, input: this.input, nodes, sessions: [...this.#sessionLog] };
  }

  getState(nodeId: string): NodeState {
    return this.#states.get(nodeId) ?? NodeState.Pending;
  }

  /**
   * Take from a running node's event whatever this state has to remember — its session, which a
   * checkpoint needs while the node is still in flight, not only once it ends.
   */
  observe(event: MoiraiEvent): void {
    if (event.type !== EventType.NodeSession) return;

    this.setActiveSession(event.nodeId, event.sessionId);
  }

  /** Set a node's lifecycle state without announcing it; used for silent resets such as re-arm. */
  setState(nodeId: string, state: NodeState): void {
    this.#states.set(nodeId, state);

    if (RunState.#TERMINAL_STATES.has(state)) this.closeSession(nodeId);
  }

  /** Transition a node to a new lifecycle state and produce the event announcing the change. */
  enter(nodeId: string, state: NodeState): MoiraiEvent {
    this.setState(nodeId, state);

    return {
      type: EventType.NodeStateChanged,
      nodeId,
      state,
      iteration: this.getIteration(nodeId),
    };
  }

  getIteration(nodeId: string): number {
    return this.#iterations.get(nodeId) ?? 0;
  }

  /** Advance a node into its next iteration and return the new count (1 on the first entry). */
  enterIteration(nodeId: string): number {
    const next = this.getIteration(nodeId) + 1;

    this.#iterations.set(nodeId, next);

    return next;
  }

  getOutput(nodeId: string): JsonValue | undefined {
    return this.#outputs.get(nodeId);
  }

  setOutput(nodeId: string, output: JsonValue): void {
    this.#outputs.set(nodeId, output);
  }

  setAnswer(nodeId: string, answer: JsonValue): void {
    this.#answers.set(nodeId, answer);
  }

  /** The session a node is running in right now — what re-entering an unfinished node resumes. */
  getActiveSession(nodeId: string): string | undefined {
    return this.#activeSessions.get(nodeId);
  }

  setActiveSession(nodeId: string, sessionId: string): void {
    this.#activeSessions.set(nodeId, sessionId);
    this.#sessionLog.add(sessionId);
  }

  /** The session of a node's last finished run — what an explicit `session: resume` continues. */
  getLastSession(nodeId: string): string | undefined {
    return this.#lastSessions.get(nodeId);
  }

  /**
   * Scratch the session a node ran in, keeping it only as its last one. A node that finishes lets
   * go of its context, so the next iteration of a looping node starts a fresh one.
   */
  closeSession(nodeId: string): void {
    const sessionId = this.#activeSessions.get(nodeId);

    if (!sessionId) return;

    this.#activeSessions.delete(nodeId);
    this.#lastSessions.set(nodeId, sessionId);
  }

  /** The run-state a node's prompt is templated against. */
  templateContext(): TemplateContext {
    return {
      outputs: Object.fromEntries(this.#outputs),
      answers: Object.fromEntries(this.#answers),
      vars: this.vars,
      input: this.input,
    };
  }

  /** The run-state an edge condition evaluates against, scoped to the source node's iteration. */
  conditionContext(nodeId: string): ConditionContext {
    return {
      outputs: Object.fromEntries(this.#outputs),
      answers: Object.fromEntries(this.#answers),
      vars: this.vars,
      input: this.input,
      iteration: this.getIteration(nodeId),
    };
  }
}
