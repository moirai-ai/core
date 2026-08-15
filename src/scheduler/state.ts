import { type VarValue } from '../config/model.js';
import { type Flow } from '../flows/model.js';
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
  // Run-wide inputs, fixed for the run.
  readonly vars: Record<string, VarValue>;
  readonly input?: JsonValue;

  // Per-node run state, keyed by node id.
  readonly #outputs = new Map<string, JsonValue>();
  readonly #answers = new Map<string, JsonValue>();
  readonly #states = new Map<string, NodeState>();
  readonly #iterations = new Map<string, number>();
  readonly #sessionIds = new Map<string, string>();

  constructor(flow: Flow, options: RunStateOptions = {}) {
    this.vars = options.vars ?? {};
    this.input = options.input;

    for (const node of flow.nodes) {
      this.#states.set(node.id, NodeState.Pending);
      this.#iterations.set(node.id, 0);
    }
  }

  stateOf(nodeId: string): NodeState {
    return this.#states.get(nodeId) ?? NodeState.Pending;
  }

  /** Set a node's lifecycle state without announcing it; used for silent resets such as re-arm. */
  setState(nodeId: string, state: NodeState): void {
    this.#states.set(nodeId, state);
  }

  /** Transition a node to a new lifecycle state and produce the event announcing the change. */
  enter(nodeId: string, state: NodeState): MoiraiEvent {
    this.#states.set(nodeId, state);

    return {
      type: EventType.NodeStateChanged,
      nodeId,
      state,
      iteration: this.iterationOf(nodeId),
    };
  }

  iterationOf(nodeId: string): number {
    return this.#iterations.get(nodeId) ?? 0;
  }

  /** Advance a node into its next iteration and return the new count (1 on the first entry). */
  enterIteration(nodeId: string): number {
    const next = this.iterationOf(nodeId) + 1;

    this.#iterations.set(nodeId, next);

    return next;
  }

  outputOf(nodeId: string): JsonValue | undefined {
    return this.#outputs.get(nodeId);
  }

  setOutput(nodeId: string, output: JsonValue): void {
    this.#outputs.set(nodeId, output);
  }

  setAnswer(nodeId: string, answer: JsonValue): void {
    this.#answers.set(nodeId, answer);
  }

  sessionIdOf(nodeId: string): string | undefined {
    return this.#sessionIds.get(nodeId);
  }

  setSessionId(nodeId: string, sessionId: string): void {
    this.#sessionIds.set(nodeId, sessionId);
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
      iteration: this.iterationOf(nodeId),
    };
  }
}
