import { type MoiraiEvent } from '../runs/model.js';
import { type RunSnapshot } from './model.js';

/**
 * Where a run's history is kept: every event it emits, and the checkpoint it can be picked up from.
 * The executor records through this port and never touches a filesystem itself, so a run can be
 * kept on disk, in a database, or — in tests — in memory.
 */
export interface RunStore {
  /** Record one event of the run, in the order it was emitted. */
  append(event: MoiraiEvent): Promise<void>;

  /** Replace the run's checkpoint with the state it has reached. */
  save(snapshot: RunSnapshot): Promise<void>;

  /** Flush whatever is still owed and release the store. */
  close(): Promise<void>;
}
