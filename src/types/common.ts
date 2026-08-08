/** A JSON Schema document, kept structurally loose at the type level. */
export type JsonSchema = Record<string, unknown>;

/** Any value that can appear in run-state or a node output. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Reasoning effort level, mapped to the `claude --effort` flag. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Permission mode, mapped to the `claude --permission-mode` flag. */
export type PermissionMode =
  'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';
