import { MoiraiError } from '../error.js';

/** Thrown when a workspace cannot give up what was asked of it — a missing flow, an unusable id. */
export class WorkspaceError extends MoiraiError {}
