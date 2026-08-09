/** Binary operators permitted in an edge condition expression. */
export enum BinaryOperator {
  StrictEqual = '===',
  StrictNotEqual = '!==',
  LooseEqual = '==',
  LooseNotEqual = '!=',
  LessThan = '<',
  GreaterThan = '>',
  LessThanOrEqual = '<=',
  GreaterThanOrEqual = '>=',
  And = '&&',
  Or = '||',
  Add = '+',
  Subtract = '-',
  Multiply = '*',
  Divide = '/',
  Modulo = '%',
}

/** Unary operators permitted in an edge condition expression. */
export enum UnaryOperator {
  Not = '!',
  Negate = '-',
  UnaryPlus = '+',
}

/** Run-state made available to an edge condition expression. */
export interface ConditionContext {
  outputs: Record<string, unknown>;
  input?: unknown;
  answers?: Record<string, unknown>;
  vars?: Record<string, unknown>;
  iteration?: number;
}
