import { type PauseSnapshot } from '../history/model.js';
import { describeError } from '../utils/describe-error.js';
import { type PendingPause } from './control.js';
import { type LoopSignal, SignalKind } from './signal.js';

/**
 * The pauses a run is holding, and what each of them holds back. A pause names one node, or the
 * whole run when it names none; a held node is left out of the scheduler's race and any start owed
 * to it is kept here until its pause lifts, while every other branch keeps running.
 */
export class PauseBook {
  readonly #pauses: AsyncIterator<PendingPause> | undefined;

  /** Pauses in force, keyed by node, plus the run-wide one that holds everything. */
  readonly #nodePauses = new Map<string, PendingPause>();
  #runPause: PendingPause | undefined;

  /** The wait for the next pause to be raised, and one per pause for the resume that lifts it. */
  #nextPause: Promise<LoopSignal> | undefined;
  readonly #resumeWaits = new Map<PendingPause, Promise<LoopSignal>>();

  /** Node starts a pause is holding back, in the order they became ready. */
  readonly #deferredStarts = new Set<string>();

  constructor(pauses?: AsyncIterable<PendingPause>) {
    this.#pauses = pauses?.[Symbol.asyncIterator]();
  }

  /** Whether a node is held, either by a pause of its own or by one over the whole run. */
  isPaused(nodeId: string): boolean {
    return !!this.#runPause || this.#nodePauses.has(nodeId);
  }

  /** Whether the run still owes the book something: a pause in force, or a start held back. */
  hasPending(): boolean {
    return this.#resumeWaits.size > 0 || this.#deferredStarts.size > 0;
  }

  /** The waits this book contributes to the scheduler's race. */
  collectWaits(): Promise<LoopSignal>[] {
    const waits = [...this.#resumeWaits.values()];

    if (this.#nextPause) waits.push(this.#nextPause);

    return waits;
  }

  /** Wait for the next pause on the control channel, holding it as soon as it is raised. */
  watch(): void {
    const pauses = this.#pauses;

    if (!pauses) return;

    this.#nextPause = pauses.next().then(
      (result): LoopSignal => {
        const pending = result.done === true ? null : result.value;

        if (pending) this.#hold(pending);

        return { kind: SignalKind.Pause, pending };
      },
      (): LoopSignal => ({ kind: SignalKind.Pause, pending: null }),
    );
  }

  /** Give up on the control channel: it has ended, so no further pause can be raised. */
  stopWatching(): void {
    this.#nextPause = undefined;
  }

  /** Drop a pause that has been lifted, along with the wait that was watching for its resume. */
  release(pause: PendingPause): void {
    this.#resumeWaits.delete(pause);

    if (!pause.nodeId) {
      this.#runPause = undefined;
      return;
    }

    if (this.#nodePauses.get(pause.nodeId) === pause) this.#nodePauses.delete(pause.nodeId);
  }

  /** Keep a node's start back until its pause lifts; false when it was already being held. */
  deferStart(nodeId: string): boolean {
    if (this.#deferredStarts.has(nodeId)) return false;

    this.#deferredStarts.add(nodeId);

    return true;
  }

  /** The held starts no pause holds back any more, in the order they became ready. */
  takeReleasableStarts(): string[] {
    const released: string[] = [];

    for (const nodeId of this.#deferredStarts) {
      if (this.isPaused(nodeId)) continue;

      this.#deferredStarts.delete(nodeId);
      released.push(nodeId);
    }

    return released;
  }

  /** Give up the held starts outright: the run is over, so none of them will be run. */
  clearDeferredStarts(): void {
    this.#deferredStarts.clear();
  }

  /** The pauses in force, the run-wide one first, as a checkpoint records them. */
  takeSnapshots(): PauseSnapshot[] {
    const pauses: PauseSnapshot[] = [];

    if (this.#runPause) pauses.push({ reason: this.#runPause.reason });

    for (const [nodeId, pause] of this.#nodePauses) pauses.push({ nodeId, reason: pause.reason });

    return pauses;
  }

  /** Record a raised pause and wait for the resume that lifts it, tagged for the race. */
  #hold(pause: PendingPause): void {
    if (!pause.nodeId) {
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
          reason: describeError(error),
        }),
      ),
    );
  }
}
