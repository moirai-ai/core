import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SocketClarifyBridge } from '../clarify/socket-bridge.js';
import { NodeType } from '../flows/model.js';
import { type RunSnapshot } from '../history/model.js';
import { type JsonValue, type MoiraiEvent } from '../runs/model.js';
import { type Wakeup } from '../utils/wakeup.js';
import {
  type ApprovalDecision,
  type ApprovalRequest,
  type ClarifyQuestion,
  type PendingPause,
  type RunControl,
} from './control.js';
import { type ExecutionContext, type RunResult } from './context.js';
import { Scheduler } from './executor.js';

/**
 * A single execution of a flow and its public control surface. `start()` drives the executor and
 * resolves with the {@link RunResult}; `watchEvents()` streams events to any number of consumers; and
 * `approve`/`reject`/`answer`/`pause`/`resume`/`cancel` feed decisions back in. It implements
 * {@link RunControl}, so the executor obtains them through the same object the caller drives — no
 * separate channel.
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

  // Pauses in force and those still queued for the executor, keyed by node (the run when absent).
  readonly #pauseResumes = new Map<string | undefined, (reason: string) => void>();
  readonly #pauseQueue: PendingPause[] = [];
  #pauseWake: ((result: IteratorResult<PendingPause>) => void) | undefined;

  // The replayable event stream shared with `watchEvents()` consumers.
  readonly #buffer: MoiraiEvent[] = [];
  #wakeups: Wakeup[] = [];
  #closed = false;

  constructor(context: ExecutionContext) {
    this.id = context.runId;
    this.#baseContext = context;

    if (context.signal) {
      context.signal.addEventListener('abort', () => this.cancel(), { once: true });
    }

    if (context.snapshot) this.#rehydratePauses(context.snapshot);
  }

  /**
   * Run the flow to completion, streaming its events to `watchEvents()` consumers along the way. When
   * any node clarifies, a {@link SocketClarifyBridge} is started for the run and torn down at the
   * end; its socket and the `moirai-ask` launch are threaded to the executor and the caller. An
   * injected bridge belongs to the caller; a self-managed one is started and closed here.
   */
  async start(): Promise<RunResult> {
    const owned =
      !this.#baseContext.clarify && this.#needsClarify()
        ? new SocketClarifyBridge(this.#socketPath())
        : undefined;

    if (owned) await owned.start();

    const context: ExecutionContext = {
      ...this.#baseContext,
      control: this,
      signal: this.#controller.signal,
      clarify: this.#baseContext.clarify ?? owned,
      clarifyLaunch: !owned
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

      if (owned) await owned.close();
    }
  }

  /** Stream the run's events; may be consumed by more than one reader, each from the start. */
  async *watchEvents(): AsyncGenerator<MoiraiEvent> {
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

    if (resolve) {
      this.#pendingAnswers.delete(nodeId);
      resolve(value);
      return;
    }

    this.#bufferedAnswers.set(nodeId, value);
  }

  /** Hold a node — or every node, when none is named — until `resume` lifts it. */
  pause(options: { nodeId?: string; reason?: string } = {}): void {
    if (this.#pauseResumes.has(options.nodeId)) return;

    const pending: PendingPause = {
      nodeId: options.nodeId,
      reason: options.reason ?? 'paused by request',
      resumed: new Promise((resolve) => {
        this.#pauseResumes.set(options.nodeId, resolve);
      }),
    };
    const wake = this.#pauseWake;

    this.#pauseWake = undefined;

    if (!wake) {
      this.#pauseQueue.push(pending);
      return;
    }

    wake({ done: false, value: pending });
  }

  /** Lift the pause on a node — or the one over the whole run when no node is named. */
  resume(options: { nodeId?: string; reason?: string } = {}): void {
    const lift = this.#pauseResumes.get(options.nodeId);

    if (!lift) return;

    this.#pauseResumes.delete(options.nodeId);
    lift(options.reason ?? 'resumed by request');
  }

  /** Cancel the run: abort in-flight nodes and release anything waiting on a decision or a pause. */
  cancel(): void {
    this.#controller.abort();

    Run.#drain(this.#pendingApprovals, { approved: false, reason: 'run canceled' });
    Run.#drain(this.#pendingAnswers, null);
    Run.#drain(this.#pauseResumes, 'run canceled');
  }

  /** {@link RunControl}: the executor awaits a decision that `approve`/`reject`/`cancel` resolve. */
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const buffered = this.#bufferedDecisions.get(request.nodeId);

      if (buffered) {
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

  /**
   * {@link RunControl}: the pauses `pause()` raises, handed over in order. Written out rather than
   * as an async generator so that a pause reaches the executor on the tick it is raised.
   */
  watchPauses(): AsyncIterable<PendingPause> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<PendingPause>> => {
          const pending = this.#pauseQueue.shift();

          if (pending) return Promise.resolve({ done: false, value: pending });

          return new Promise((resolve) => {
            this.#pauseWake = resolve;
          });
        },
      }),
    };
  }

  /**
   * Bring a checkpointed run back held: the whole run is paused, keeping its own pause reason when
   * it had one, and every node it was holding is held again. One `resume()` releases the run, so
   * picking a run up after an interruption is the same move as lifting an ordinary pause.
   */
  #rehydratePauses(snapshot: RunSnapshot): void {
    const runPause = snapshot.pauses.find((pause) => !pause.nodeId);

    this.pause({ reason: runPause?.reason ?? 'resumed from checkpoint' });

    for (const pause of snapshot.pauses) {
      if (pause.nodeId) this.pause({ nodeId: pause.nodeId, reason: pause.reason });
    }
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

    if (resolve) {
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

  /**
   * Settle every waiter of a map with the same value, dropping each as it is settled, so a map
   * never keeps a resolver that has already been called.
   */
  static #drain<Key, Value>(waiters: Map<Key, (value: Value) => void>, value: Value): void {
    for (const [key, settle] of waiters) {
      waiters.delete(key);
      settle(value);
    }
  }
}
