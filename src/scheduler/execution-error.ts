import { MoiraiError } from '../error.js';

/** Thrown for a run that cannot proceed (an unsupported node type or a malformed router output). */
export class ExecutionError extends MoiraiError {}
