import { type MoiraiEvent } from '../runs/model.js';
import { type ApprovalDecision, type ApprovalRequest, type RunControl } from './control.js';
import { execute, type ExecutionContext, type RunResult } from './executor.js';

/**
 * A single execution of a flow and its public control surface. `start()` drives the executor and
 * resolves with the {@link RunResult}; `events()` streams events to any number of consumers; and
 * `approve`/`reject`/`cancel` feed decisions back in. It implements {@link RunControl}, so the
 * executor obtains approvals through the same object the caller drives — no separate channel.
 */
export class Run implements RunControl {
  readonly id: string;

  private readonly context: ExecutionContext;
  private readonly controller = new AbortController();
  private readonly pendingApprovals = new Map<string, (decision: ApprovalDecision) => void>();
  private readonly bufferedDecisions = new Map<string, ApprovalDecision>();
  private readonly buffer: MoiraiEvent[] = [];
  private wakeups: (() => void)[] = [];
  private closed = false;

  constructor(context: ExecutionContext) {
    this.id = context.runId;
    this.context = { ...context, control: this, signal: this.controller.signal };

    if (context.signal !== undefined) {
      context.signal.addEventListener('abort', () => this.cancel(), { once: true });
    }
  }

  /** Run the flow to completion, streaming its events to `events()` consumers along the way. */
  async start(): Promise<RunResult> {
    const generator = execute(this.context);

    let step = await generator.next();
    while (!step.done) {
      this.emit(step.value);
      step = await generator.next();
    }

    this.closed = true;
    this.wake();

    return step.value;
  }

  /** Stream the run's events; may be consumed by more than one reader, each from the start. */
  async *events(): AsyncGenerator<MoiraiEvent> {
    let index = 0;

    while (true) {
      if (index < this.buffer.length) {
        yield this.buffer[index];
        index++;
        continue;
      }

      if (this.closed) return;

      await new Promise<void>((resolve) => this.wakeups.push(resolve));
    }
  }

  /** Approve a node waiting at an approval gate, letting the run route onward. */
  approve(nodeId: string): void {
    this.decide(nodeId, { approved: true });
  }

  /** Reject a node waiting at an approval gate; the run follows its `onReject`. */
  reject(nodeId: string, options: { reason?: string } = {}): void {
    this.decide(nodeId, { approved: false, reason: options.reason });
  }

  /** Cancel the run: abort in-flight nodes and release anything waiting on a decision. */
  cancel(): void {
    this.controller.abort();

    for (const [, resolve] of this.pendingApprovals) resolve({ approved: false, reason: 'run canceled' });

    this.pendingApprovals.clear();
  }

  /** {@link RunControl}: the executor awaits a decision that `approve`/`reject`/`cancel` resolve. */
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const buffered = this.bufferedDecisions.get(request.nodeId);

      if (buffered !== undefined) {
        this.bufferedDecisions.delete(request.nodeId);
        resolve(buffered);
        return;
      }

      this.pendingApprovals.set(request.nodeId, resolve);
    });
  }

  private decide(nodeId: string, decision: ApprovalDecision): void {
    const resolve = this.pendingApprovals.get(nodeId);

    if (resolve !== undefined) {
      this.pendingApprovals.delete(nodeId);
      resolve(decision);
      return;
    }

    this.bufferedDecisions.set(nodeId, decision);
  }

  private emit(event: MoiraiEvent): void {
    this.buffer.push(event);
    this.wake();
  }

  private wake(): void {
    const wakeups = this.wakeups;
    this.wakeups = [];

    for (const resolve of wakeups) resolve();
  }
}

/** Create a {@link Run} for a flow execution. The run does not start until `start()` is called. */
export function createRun(context: ExecutionContext): Run {
  return new Run(context);
}
