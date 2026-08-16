import { type RunSnapshot } from '../history/model.js';
import { type RunStore } from '../history/store.js';
import { EventType, type MoiraiEvent } from '../runs/model.js';

/** How a run is recorded: where to record it, and how to ask the run for its current checkpoint. */
export interface RunRecorderOptions {
  /**
   * Opens the store the run is recorded into; without it the run keeps no history. Opened on the
   * first event and closed when the run ends, so an unstarted run holds nothing open.
   */
  openStore?: () => Promise<RunStore>;
  takeSnapshot: () => RunSnapshot;
}

/**
 * Mirrors a run into its store on the way out: each event is logged before the caller sees it, and
 * the ones that leave the run in a new state are followed by a checkpoint. Wrapping the stream —
 * rather than being called from inside the loop — is what guarantees nothing is delivered that was
 * not recorded first.
 */
export class RunRecorder {
  /** The events after which the run has reached a state worth checkpointing. */
  static readonly #CHECKPOINTED_EVENTS = new Set([
    EventType.NodeStateChanged,
    EventType.NodeSession,
    EventType.RunPaused,
    EventType.RunResumed,
    EventType.RunFinished,
  ]);

  readonly #openStore: (() => Promise<RunStore>) | undefined;
  readonly #takeSnapshot: () => RunSnapshot;

  constructor(options: RunRecorderOptions) {
    this.#openStore = options.openStore;
    this.#takeSnapshot = options.takeSnapshot;
  }

  /** Pass a run's events through, recording each one and checkpointing where it matters. */
  async *record<Result>(
    events: AsyncGenerator<MoiraiEvent, Result>,
  ): AsyncGenerator<MoiraiEvent, Result> {
    const store = await this.#openStore?.();

    if (!store) return yield* events;

    try {
      let step = await events.next();

      while (!step.done) {
        await store.append(step.value);

        if (RunRecorder.#CHECKPOINTED_EVENTS.has(step.value.type)) {
          await store.save(this.#takeSnapshot());
        }

        yield step.value;

        step = await events.next();
      }

      return step.value;
    } finally {
      await store.close();
    }
  }
}
