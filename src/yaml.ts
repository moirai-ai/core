import { parse as parseYamlDocument } from 'yaml';

import { ValidationError } from './errors/index.js';

/** Parse YAML text into a plain value, wrapping syntax errors as {@link ValidationError}. */
export function parseYaml(content: string, source: string): unknown {
  try {
    return parseYamlDocument(content);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new ValidationError(`${source}: invalid YAML — ${detail}`, { cause });
  }
}
