import { type VarValue } from '../config/model.js';
import { type JsonValue } from '../runs/model.js';
import { TemplateError } from './errors.js';
import { TemplateSource } from './model.js';

/** Run-state a template resolves against. `input` is the whole run input value, if any. */
export interface TemplateContext {
  outputs: Record<string, JsonValue>;
  vars: Record<string, VarValue>;
  answers: Record<string, JsonValue>;
  input?: JsonValue;
}

/** Matches a single `{{ reference }}`; the inner capture excludes braces and is trimmed. */
const REFERENCE_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/gu;

const SOURCES = new Map<string, TemplateSource>(
  Object.values(TemplateSource).map((source): [string, TemplateSource] => [source, source]),
);

/**
 * Resolve a dotted reference (e.g. `outputs.implement.diff`, `input.0`, `vars.branch`) to its
 * run-state value. An unknown source or any absent segment resolves to `null`; rendering stays
 * total, and missing references are instead caught up front at flow-validation time.
 */
export function resolveReference(reference: string, context: TemplateContext): JsonValue {
  const segments = reference.split('.').map((segment) => segment.trim());
  const source = SOURCES.get(segments[0] ?? '');

  if (source === undefined) return null;

  let current = resolveSourceValue(source, context);

  for (const segment of segments.slice(1)) {
    if (current === null) return null;

    current = readSegment(current, segment);
  }

  return current;
}

/** Every `{{ reference }}` a template carries, in the order they appear, braces and spacing gone. */
export function templateReferences(text: string): string[] {
  return [...text.matchAll(REFERENCE_PATTERN)].map((match) => match[1] ?? '');
}

/**
 * Replace every `{{ reference }}` in `text` with its run-state value: strings verbatim, other
 * scalars stringified, objects and arrays as JSON, and both `null` and absent references as
 * `"null"`.
 */
export function renderTemplate(text: string, context: TemplateContext): string {
  return text.replaceAll(REFERENCE_PATTERN, (_match, reference: string) =>
    stringify(resolveReference(reference, context)),
  );
}

function resolveSourceValue(source: TemplateSource, context: TemplateContext): JsonValue {
  switch (source) {
    case TemplateSource.Outputs:
      return context.outputs;
    case TemplateSource.Vars:
      return context.vars;
    case TemplateSource.Answers:
      return context.answers;
    case TemplateSource.Input:
      return context.input ?? null;
    default:
      throw new TemplateError(`Unknown template source: ${source}.`);
  }
}

function readSegment(current: JsonValue, segment: string): JsonValue {
  if (current === null) return null;

  if (Array.isArray(current)) {
    const index = Number(segment);

    if (!Number.isInteger(index) || index < 0 || index >= current.length) return null;

    return current[index] ?? null;
  }

  if (typeof current !== 'object' || !(segment in current)) return null;

  return current[segment] ?? null;
}

function stringify(value: JsonValue): string {
  if (typeof value === 'string') return value;

  if (value === null) return 'null';

  if (typeof value === 'number' || typeof value === 'boolean') return String(value);

  return JSON.stringify(value);
}
