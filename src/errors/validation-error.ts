import { MoiraiError } from './moirai-error.js';

/** Thrown when a `.moirai/` file fails schema validation or is not valid YAML. */
export class ValidationError extends MoiraiError {}
