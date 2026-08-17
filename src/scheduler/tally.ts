import { RunStatus, type RunTotals } from '../runs/model.js';

/** How a tally is set up: the clock it measures with, what cancels the run, and what it inherits. */
export interface RunTallyOptions {
  now: () => number;
  signal?: AbortSignal;
  /** What a resumed run had already spent before it was picked up. */
  spent?: RunTotals;
}

/**
 * What a run has spent and where it stands. Cost, finished nodes, and elapsed time accumulate here,
 * along with the two ways a run ends early — a node failed, or a rejected approval stopped it — so
 * the rest of the scheduler asks one object whether there is any point starting more work.
 */
export class RunTally {
  readonly #now: () => number;
  readonly #signal: AbortSignal | undefined;

  /** Time carried over from the run this one resumed, plus the moment this stretch began. */
  readonly #elapsedBefore: number;
  #startedAt = 0;

  #usd: number;
  #succeededCount: number;
  #failed = false;
  #stopped = false;

  constructor(options: RunTallyOptions) {
    this.#now = options.now;
    this.#signal = options.signal;
    this.#elapsedBefore = options.spent?.ms ?? 0;
    this.#usd = options.spent?.usd ?? 0;
    this.#succeededCount = options.spent?.nodes ?? 0;
  }

  /** Start measuring this stretch of the run. */
  start(): void {
    this.#startedAt = this.#now();
  }

  addCost(usd: number): void {
    this.#usd += usd;
  }

  countSucceeded(): void {
    this.#succeededCount++;
  }

  /** A node failed, which ends the run. */
  fail(): void {
    this.#failed = true;
  }

  /** A rejected approval with nowhere to route ends the run without failing it. */
  stop(): void {
    this.#stopped = true;
  }

  /** Whether the run is over, so nothing more should be started. */
  isHalted(): boolean {
    return this.#failed || this.#stopped || this.#signal?.aborted === true;
  }

  getTotals(): RunTotals {
    return {
      usd: this.#usd,
      ms: this.#elapsedBefore + (this.#now() - this.#startedAt),
      nodes: this.#succeededCount,
    };
  }

  getStatus(): RunStatus {
    if (this.#signal?.aborted === true) return RunStatus.Canceled;

    if (this.#failed) return RunStatus.Failed;

    if (this.#stopped) return RunStatus.Canceled;

    return RunStatus.Succeeded;
  }
}
