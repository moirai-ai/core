import { MoiraiError } from '../error.js';

/** Thrown when a `{{ }}` template references run-state that cannot be resolved. */
export class TemplateError extends MoiraiError {}
