import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';

import { type JsonSchema } from '../flows/model.js';
import { type JsonValue } from '../runs/model.js';

/**
 * Validates node outputs against their `outputSchema` (JSON Schema) via ajv. Compiled validators
 * are cached by schema reference, so a node inside a loop compiles its schema once. Schemas are
 * treated leniently (`strict: false`) since they are authored by users; an empty schema accepts
 * any output.
 */
export class OutputValidator {
  readonly #ajv = new Ajv({ allErrors: true, strict: false });
  readonly #compiled = new WeakMap<JsonSchema, ValidateFunction>();

  /** Return a message per validation error; an empty array means the output satisfies the schema. */
  validate(schema: JsonSchema, output: JsonValue): string[] {
    const validate = this.#compile(schema);

    if (validate(output)) return [];

    return (validate.errors ?? []).map((error) => OutputValidator.#formatError(error));
  }

  #compile(schema: JsonSchema): ValidateFunction {
    const cached = this.#compiled.get(schema);

    if (cached !== undefined) return cached;

    const validate = this.#ajv.compile(schema);

    this.#compiled.set(schema, validate);

    return validate;
  }

  static #formatError(error: ErrorObject): string {
    const path = error.instancePath === '' ? '(root)' : error.instancePath;

    return `${path} ${error.message ?? 'is invalid'}`;
  }
}
