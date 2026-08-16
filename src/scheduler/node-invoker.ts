import { type Adapter } from '../agents/model.js';
import { resolveAgentId } from '../agents/resolve.js';
import { type AgentNode, NodeType, type RouterNode } from '../flows/model.js';
import { type CliAdapter, type InvocationRequest } from '../runner/adapter.js';
import { getAdapter as defaultGetAdapter } from '../runner/registry.js';
import { type JsonValue, type MoiraiEvent } from '../runs/model.js';
import { isPlainObject } from '../utils/guards.js';
import {
  buildInvocationRequest,
  buildRouterInvocationRequest,
  type InvocationBuildContext,
} from './caller.js';
import { type ExecutionContext } from './context.js';
import { ExecutionError } from './execution-error.js';
import { type FlowGraph } from './graph.js';
import { OutputValidator } from './output.js';
import { type NodeOutcome } from './signal.js';
import { type RunState } from './state.js';

/** What running a node needs beyond the run's context: the graph it belongs to, and run-state. */
export interface NodeInvokerOptions {
  context: ExecutionContext;
  graph: FlowGraph;
  state: RunState;
}

/**
 * Runs one node and reports what it produced. Everything between a node id and an outcome lives
 * here: which agent drives it, which session it continues, how its prompt is built, and whether the
 * output it came back with satisfies the node's schema.
 */
export class NodeInvoker {
  readonly #context: ExecutionContext;
  readonly #graph: FlowGraph;
  readonly #state: RunState;
  readonly #getAdapter: (id: Adapter) => CliAdapter;
  readonly #validator = new OutputValidator();

  constructor(options: NodeInvokerOptions) {
    this.#context = options.context;
    this.#graph = options.graph;
    this.#state = options.state;
    this.#getAdapter = options.context.getAdapter ?? defaultGetAdapter;
  }

  /** Run one node through its agent's adapter; unsupported node types are not yet executable. */
  async *run(nodeId: string): AsyncGenerator<MoiraiEvent, NodeOutcome> {
    const node = this.#graph.nodes.get(nodeId);

    if (!node) return { ok: false, message: `Unknown node "${nodeId}".` };

    if (node.type === NodeType.Agent) {
      return yield* this.#runAgent(
        node,
        buildInvocationRequest(node, this.#buildInvocationContext(node)),
      );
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

    if (!agent) {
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

    if (summary.sessionId) this.#state.setActiveSession(node.id, summary.sessionId);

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
      buildRouterInvocationRequest(node, this.#buildInvocationContext(node)),
    );

    if (!outcome.ok) return outcome;

    return { ...outcome, routerNext: NodeInvoker.#extractRouterNext(outcome.output, node) };
  }

  #buildInvocationContext(node: AgentNode | RouterNode): InvocationBuildContext {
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

  /**
   * The session a node is to continue: the one it was interrupted in when it is being re-entered,
   * or its last one when the node keeps its context. A node that simply runs again — the usual
   * case, and every iteration of a loop — continues nothing.
   */
  #resolveSessionId(node: AgentNode | RouterNode): string | undefined {
    const active = this.#state.getActiveSession(node.id);

    if (active) return active;

    if (node.type !== NodeType.Agent || !node.keepContext) return undefined;

    return this.#state.getLastSession(node.id);
  }

  /** Validate and extract a router's `next` choice: string ids drawn from the node's candidates. */
  static #extractRouterNext(output: JsonValue, node: RouterNode): string[] {
    if (!isPlainObject(output)) {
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
}
