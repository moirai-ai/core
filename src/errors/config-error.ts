import { MoiraiError } from './moirai-error.js';

/** Thrown when configuration is invalid or references unresolved environment values. */
export class ConfigError extends MoiraiError {}
