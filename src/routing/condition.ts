import jsep from 'jsep';

import { ConditionError } from '../errors/index.js';

/** Run-state made available to an edge condition expression. */
export interface ConditionContext {
  outputs: Record<string, unknown>;
  input?: unknown;
  answers?: Record<string, unknown>;
  vars?: Record<string, unknown>;
  iteration?: number;
}

type ExprNode = { type: string; [key: string]: unknown };

const ALLOWED_BINARY = new Set([
  '===',
  '!==',
  '==',
  '!=',
  '<',
  '>',
  '<=',
  '>=',
  '&&',
  '||',
  '+',
  '-',
  '*',
  '/',
  '%',
]);

const ALLOWED_UNARY = new Set(['!', '-', '+']);

/**
 * Evaluate a sandboxed edge condition against run-state and coerce the result to
 * a boolean. Only property access, comparison, logical, and arithmetic operators
 * are permitted — function calls, assignment, `this`, and unknown identifiers are
 * rejected, and no global scope is reachable.
 */
export function evaluateCondition(expression: string, context: ConditionContext): boolean {
  const source = expression.trim();

  if (source === '') {
    throw new ConditionError('Condition expression is empty.');
  }

  let ast: ExprNode;

  try {
    ast = jsep(source) as unknown as ExprNode;
  } catch (cause) {
    throw new ConditionError(`Failed to parse condition: ${source}`, { cause });
  }

  const scope: Record<string, unknown> = {
    outputs: context.outputs,
    input: context.input,
    answers: context.answers,
    vars: context.vars,
    iteration: context.iteration,
  };

  return Boolean(evaluate(ast, scope, source));
}

function evaluate(node: ExprNode, scope: Record<string, unknown>, source: string): unknown {
  switch (node.type) {
    case 'Literal':
      return node.value;

    case 'Identifier': {
      const name = node.name as string;

      if (!(name in scope)) {
        throw new ConditionError(`Unknown identifier "${name}" in condition: ${source}`);
      }

      return scope[name];
    }

    case 'MemberExpression': {
      const object = evaluate(node.object as ExprNode, scope, source);

      if (object === null || object === undefined) {
        return undefined;
      }

      const property = node.property as ExprNode;
      const key = node.computed
        ? String(evaluate(property, scope, source))
        : (property.name as string);

      return (object as Record<string, unknown>)[key];
    }

    case 'UnaryExpression': {
      const operator = node.operator as string;

      if (!ALLOWED_UNARY.has(operator)) {
        throw new ConditionError(`Operator "${operator}" is not allowed in condition: ${source}`);
      }

      const argument = evaluate(node.argument as ExprNode, scope, source);

      if (operator === '!') {
        return !argument;
      }

      return operator === '-' ? -toNumber(argument) : toNumber(argument);
    }

    case 'BinaryExpression': {
      const operator = node.operator as string;

      if (!ALLOWED_BINARY.has(operator)) {
        throw new ConditionError(`Operator "${operator}" is not allowed in condition: ${source}`);
      }

      const left = node.left as ExprNode;
      const right = node.right as ExprNode;

      if (operator === '&&') {
        return evaluate(left, scope, source) && evaluate(right, scope, source);
      }

      if (operator === '||') {
        return evaluate(left, scope, source) || evaluate(right, scope, source);
      }

      return applyBinary(operator, evaluate(left, scope, source), evaluate(right, scope, source));
    }

    case 'ConditionalExpression':
      return evaluate(node.test as ExprNode, scope, source)
        ? evaluate(node.consequent as ExprNode, scope, source)
        : evaluate(node.alternate as ExprNode, scope, source);

    case 'ArrayExpression':
      return (node.elements as ExprNode[]).map((element) => evaluate(element, scope, source));

    default:
      throw new ConditionError(`Unsupported expression "${node.type}" in condition: ${source}`);
  }
}

function applyBinary(operator: string, left: unknown, right: unknown): unknown {
  switch (operator) {
    case '===':
      return left === right;
    case '!==':
      return left !== right;
    case '==':
      // eslint-disable-next-line eqeqeq
      return left == right;
    case '!=':
      // eslint-disable-next-line eqeqeq
      return left != right;
    case '<':
      return compare(left, right) < 0;
    case '>':
      return compare(left, right) > 0;
    case '<=':
      return compare(left, right) <= 0;
    case '>=':
      return compare(left, right) >= 0;
    case '+':
      if (typeof left === 'string' || typeof right === 'string') {
        return String(left) + String(right);
      }
      return toNumber(left) + toNumber(right);
    case '-':
      return toNumber(left) - toNumber(right);
    case '*':
      return toNumber(left) * toNumber(right);
    case '/':
      return toNumber(left) / toNumber(right);
    default:
      return toNumber(left) % toNumber(right);
  }
}

function compare(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }

  const leftText = String(left);
  const rightText = String(right);

  if (leftText < rightText) {
    return -1;
  }

  return leftText > rightText ? 1 : 0;
}

function toNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number(value);
}
