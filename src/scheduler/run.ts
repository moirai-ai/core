import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SocketClarifyBridge } from '../clarify/socket-bridge.js';
import { NodeType } from '../flows/model.js';
import { type JsonValue, type MoiraiEvent } from '../runs/model.js';
import {
  type ApprovalDecision,
  type ApprovalRequest,
  type ClarifyQuestion,
  type RunControl,
} from './control.js';
import { type ExecutionContext, type RunResult, Scheduler } from './executor.js';

/**
 * A single execution of a flow and its public control surface. `start()` drives the executor and
 * resolves with the {@link RunResult}; `events()` streams events to any number of consumers; and
 * `approve`/`reject`/`cancel` feed decisions back in. It implements {@link RunControl}, so the
 * executor obtains approvals through the same object the caller drives — no separate channel.
 */
export class Run implements RunControl {
  readonly id: string;

  // Configuration and cancellation.
  readonly #baseContext: ExecutionContext;
  readonly #controller = new AbortController();

  // Pending and buffered human decisions/answers (race-safe against gate registration).
  readonly #pendingApprovals = new Map<string, (decision: ApprovalDecision) => void>();
  readonly #bufferedDecisions = new Map<string, ApprovalDecision>();
  readonly #pendingAnswers = new Map<string, (value: JsonValue) => void>();
  readonly #bufferedAnswers = new Map<string, JsonValue>();

  // The replayable event stream shared with `events()` consumers.
  readonly #buffer: MoiraiEvent[] = [];
  #wakeups: (() => void)[] = [];
  #closed = false;

  constructor(context: ExecutionContext) {
    this.id = context.runId;
    this.#baseContext = context;

    if (context.signal !== undefined) {
      context.signal.addEventListener('abort', () => this.cancel(), { once: true });
    }
  }

  /**
   * Run the flow to completion, streaming its events to `events()` consumers along the way. When
   * any node clarifies, a {@link SocketClarifyBridge} is started for the run and torn down at the
   * end; its socket and the `moirai-ask` launch are threaded to the executor and the caller.
   */
  async start(): Promise<RunResult> {
    // An injected bridge is owned by the caller; a self-managed one is started and closed here.
    const owned =
      this.#baseContext.clarify === undefined && this.#needsClarify()
        ? new SocketClarifyBridge(this.#socketPath())
        : undefined;

    if (owned !== undefined) await owned.start();

    const context: ExecutionContext = {
      ...this.#baseContext,
      control: this,
      signal: this.#controller.signal,
      clarify: this.#baseContext.clarify ?? owned,
      clarifyLaunch:
        owned === undefined
          ? this.#baseContext.clarifyLaunch
          : { socketPath: owned.socketPath, command: process.execPath, args: [Run.#askBinPath()] },
    };

    try {
      const generator = Scheduler.execute(context);

      let step = await generator.next();
      while (!step.done) {
        this.#emit(step.value);
        step = await generator.next();
      }

      return step.value;
    } finally {
      this.#closed = true;
      this.#wake();

      if (owned !== undefined) await owned.close();
    }
  }

  /** Stream the run's events; may be consumed by more than one reader, each from the start. */
  async *events(): AsyncGenerator<MoiraiEvent> {
    let index = 0;

    while (true) {
      if (index < this.#buffer.length) {
        yield this.#buffer[index];
        index++;
        continue;
      }

      if (this.#closed) return;

      await new Promise<void>((resolve) => this.#wakeups.push(resolve));
    }
  }

  /** Approve a node waiting at an approval gate, letting the run route onward. */
  approve(nodeId: string): void {
    this.#decide(nodeId, { approved: true });
  }

  /** Reject a node waiting at an approval gate; the run follows its `onReject`. */
  reject(nodeId: string, options: { reason?: string } = {}): void {
    this.#decide(nodeId, { approved: false, reason: options.reason });
  }

  /** Answer a node's mid-run `ask_user` question, letting the agent continue in the same session. */
  answer(nodeId: string, value: JsonValue): void {
    const resolve = this.#pendingAnswers.get(nodeId);

    if (resolve !== undefined) {
      this.#pendingAnswers.delete(nodeId);
      resolve(value);
      return;
    }

    this.#bufferedAnswers.set(nodeId, value);
  }

  /** Cancel the run: abort in-flight nodes and release anything waiting on a decision. */
  cancel(): void {
    this.#controller.abort();

    for (const [, resolve] of this.#pendingApprovals) {
      resolve({ approved: false, reason: 'run canceled' });
    }

    for (const [, resolve] of this.#pendingAnswers) resolve(null);

    this.#pendingApprovals.clear();
    this.#pendingAnswers.clear();
  }

  /** {@link RunControl}: the executor awaits a decision that `approve`/`reject`/`cancel` resolve. */
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const buffered = this.#bufferedDecisions.get(request.nodeId);

      if (buffered !== undefined) {
        this.#bufferedDecisions.delete(request.nodeId);
        resolve(buffered);
        return;
      }

      this.#pendingApprovals.set(request.nodeId, resolve);
    });
  }

  /** {@link RunControl}: the executor awaits an answer that `answer`/`cancel` resolve. */
  requestAnswer(question: ClarifyQuestion): Promise<JsonValue> {
    return new Promise((resolve) => {
      const buffered = this.#bufferedAnswers.get(question.nodeId);

      if (buffered !== undefined) {
        this.#bufferedAnswers.delete(question.nodeId);
        resolve(buffered);
        return;
      }

      this.#pendingAnswers.set(question.nodeId, resolve);
    });
  }

  #needsClarify(): boolean {
    return this.#baseContext.flow.nodes.some(
      (node) => node.type === NodeType.Agent && node.interaction?.clarify === true,
    );
  }

  #socketPath(): string {
    return path.join(tmpdir(), `moirai-${this.id}-${randomUUID()}.sock`);
  }

  #decide(nodeId: string, decision: ApprovalDecision): void {
    const resolve = this.#pendingApprovals.get(nodeId);

    if (resolve !== undefined) {
      this.#pendingApprovals.delete(nodeId);
      resolve(decision);
      return;
    }

    this.#bufferedDecisions.set(nodeId, decision);
  }

  #emit(event: MoiraiEvent): void {
    this.#buffer.push(event);
    this.#wake();
  }

  #wake(): void {
    const wakeups = this.#wakeups;
    this.#wakeups = [];

    for (const resolve of wakeups) resolve();
  }

  /** Resolve the bundled `moirai-ask` MCP bridge binary, relative to this compiled module. */
  static #askBinPath(): string {
    return fileURLToPath(new URL('../bin/moirai-ask.js', import.meta.url));
  }
}
