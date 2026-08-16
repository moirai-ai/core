import { type JsonValue, type MoiraiEvent } from '../runs/model.js';
import { describeError } from '../utils/describe-error.js';
import { type ApprovalDecision, type PendingQuestion } from './control.js';
import { type LoopSignal, type NodeOutcome, SignalKind } from './signal.js';

/**
 * Everything a run is waiting on at once: the next event of each in-flight node, the approval and
 * answer each gated node owes, and the next question the clarify bridge raises. The scheduler races
 * what this collects, so a node's events arrive as they are produced rather than in node order, and
 * one node waiting on a human never stalls another.
 */
export class SignalRace {
  /** The clarify bridge's questions, and the wait for the next one. */
  readonly #questions: AsyncIterator<PendingQuestion> | undefined;
  #nextQuestion: Promise<LoopSignal> | undefined;

  /** In-flight nodes, and the wait for the next event of each. */
  readonly #running = new Map<string, AsyncGenerator<MoiraiEvent, NodeOutcome>>();
  readonly #nodeSignals = new Map<string, Promise<LoopSignal>>();

  /** The decisions and answers gated nodes are waiting for, keyed by node. */
  readonly #approvals = new Map<string, Promise<LoopSignal>>();
  readonly #answers = new Map<string, Promise<LoopSignal>>();

  constructor(questions?: AsyncIterable<PendingQuestion>) {
    this.#questions = questions?.[Symbol.asyncIterator]();
    this.watchQuestions();
  }

  /** Whether anything is still owed: a running node, or a node waiting on a human. */
  hasPending(): boolean {
    return this.#nodeSignals.size > 0 || this.#approvals.size > 0 || this.#answers.size > 0;
  }

  /** The waits to race, leaving out every node the caller says is held by a pause. */
  collectWaits(isPaused: (nodeId: string) => boolean): Promise<LoopSignal>[] {
    const waits: Promise<LoopSignal>[] = [];

    if (this.#nextQuestion) waits.push(this.#nextQuestion);

    for (const [nodeId, wait] of [...this.#approvals, ...this.#answers, ...this.#nodeSignals]) {
      if (!isPaused(nodeId)) waits.push(wait);
    }

    return waits;
  }

  /** Wait for the next question from the clarify bridge, tagged for the race. */
  watchQuestions(): void {
    const questions = this.#questions;

    if (!questions) return;

    this.#nextQuestion = questions.next().then(
      (result): LoopSignal => ({
        kind: SignalKind.Question,
        pending: result.done === true ? null : result.value,
      }),
      (): LoopSignal => ({ kind: SignalKind.Question, pending: null }),
    );
  }

  /** Give up on the clarify bridge: its stream has ended, so no further question can arrive. */
  stopQuestions(): void {
    this.#nextQuestion = undefined;
  }

  /** Take a node's event stream into the race. */
  startNode(nodeId: string, events: AsyncGenerator<MoiraiEvent, NodeOutcome>): void {
    this.#running.set(nodeId, events);
    this.primeNode(nodeId);
  }

  /** Wait for the next event of a running node, tagging the result so the race can attribute it. */
  primeNode(nodeId: string): void {
    const events = this.#running.get(nodeId);

    if (!events) return;

    this.#nodeSignals.set(
      nodeId,
      events.next().then(
        (step): LoopSignal => ({ kind: SignalKind.Node, nodeId, step }),
        (error: unknown): LoopSignal => ({
          kind: SignalKind.Node,
          nodeId,
          step: { done: true, value: { ok: false, message: describeError(error) } },
        }),
      ),
    );
  }

  /** Drop a node whose stream has ended. */
  finishNode(nodeId: string): void {
    this.#running.delete(nodeId);
    this.#nodeSignals.delete(nodeId);
  }

  /** Wait for the decision on a node held at an approval gate, tagged for the race. */
  expectApproval(nodeId: string, decision: Promise<ApprovalDecision>): void {
    this.#approvals.set(
      nodeId,
      decision.then(
        (decided): LoopSignal => ({ kind: SignalKind.Approval, nodeId, decision: decided }),
        (error: unknown): LoopSignal => ({
          kind: SignalKind.Approval,
          nodeId,
          decision: { approved: false, reason: describeError(error) },
        }),
      ),
    );
  }

  forgetApproval(nodeId: string): void {
    this.#approvals.delete(nodeId);
  }

  /** Wait for the answer to a node's mid-run question, tagged for the race. */
  expectAnswer(nodeId: string, pending: PendingQuestion, value: Promise<JsonValue>): void {
    this.#answers.set(
      nodeId,
      value.then(
        (answered): LoopSignal => ({
          kind: SignalKind.Answer,
          nodeId,
          pending,
          value: answered,
        }),
        (): LoopSignal => ({ kind: SignalKind.Answer, nodeId, pending, value: null }),
      ),
    );
  }

  forgetAnswer(nodeId: string): void {
    this.#answers.delete(nodeId);
  }
}
