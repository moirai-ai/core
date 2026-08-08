import { z } from 'zod';

/** A JSON Schema document, kept structurally loose at the type level. */
export type JsonSchema = Record<string, unknown>;

/** Any value that can appear in run-state or a node output. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Reasoning effort level, mapped to the `claude --effort` flag. */
export const EffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof EffortSchema>;

/** Permission mode, mapped to the `claude --permission-mode` flag. */
export const PermissionModeSchema = z.enum([
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
]);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

/** A JSON-Schema-shaped value (structure validated where it is used). */
export const JsonSchemaSchema = z.record(z.string(), z.unknown());
