import { MoiraiError } from '../error.js';

/** Thrown when a node attaches a tool that is unknown to, or incompatible with, its agent. */
export class ToolAttachmentError extends MoiraiError {}
