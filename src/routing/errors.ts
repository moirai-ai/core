import { MoiraiError } from '../error.js';

/** Thrown when an edge condition is malformed or uses a disallowed construct. */
export class ConditionError extends MoiraiError {}
