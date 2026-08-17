/**
 * Whether a value is a keyed object rather than an array or a scalar — the shape a mapping is
 * expected to have, whether it came from YAML, from a node's output, or from a foreign realm.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
