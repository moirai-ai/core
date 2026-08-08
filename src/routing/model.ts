/** Run-state made available to an edge condition expression. */
export interface ConditionContext {
  outputs: Record<string, unknown>;
  input?: unknown;
  answers?: Record<string, unknown>;
  vars?: Record<string, unknown>;
  iteration?: number;
}
