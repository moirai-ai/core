import { MoiraiError } from '../error.js';

/** Thrown when a run's history cannot be written, or when it holds no checkpoint to resume from. */
export class HistoryError extends MoiraiError {}
