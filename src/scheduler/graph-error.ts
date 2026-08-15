import { MoiraiError } from '../error.js';

/** Thrown when a flow's graph is malformed (bad entry, dangling edge, duplicate id). */
export class GraphError extends MoiraiError {}
