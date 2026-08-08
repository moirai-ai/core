import jsep from 'jsep';

import { BinaryOperator, type ConditionContext, UnaryOperator } from './model.js';
import { ConditionError } from './errors.js';

const ALLOWED_BINARY = new Set<string>(Object.values(BinaryOperator));

const ALLOWED_UNARY = new Set<string>(Object.values(UnaryOperator));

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

  let ast: jsep.Expression;

  try {
    ast = jsep(source);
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

function evaluate(node: jsep.Expression, scope: Record<string, unknown>, source: string): unknown {
  if (isLiteral(node)) {
    return node.value;
  }

  if (isIdentifier(node)) {
    if (!(node.name in scope)) {
      throw new ConditionError(`Unknown identifier "${node.name}" in condition: ${source}`);
    }

    return scope[node.name];
  }

  if (isMember(node)) {
    const object = evaluate(node.object, scope, source);

    if (object === null || object === undefined) {
      return undefined;
    }

    const key = memberKey(node, scope, source);

    return isRecord(object) ? object[key] : undefined;
  }

  if (isUnary(node)) {
    if (!ALLOWED_UNARY.has(node.operator)) {
      throw new ConditionError(
        `Operator "${node.operator}" is not allowed in condition: ${source}`,
      );
    }

    const argument = evaluate(node.argument, scope, source);

    if (node.operator === UnaryOperator.Not) {
      return !argument;
    }

    return node.operator === UnaryOperator.Negate ? -toNumber(argument) : toNumber(argument);
  }

  if (isBinary(node)) {
    if (!ALLOWED_BINARY.has(node.operator)) {
      throw new ConditionError(
        `Operator "${node.operator}" is not allowed in condition: ${source}`,
      );
    }

    if (node.operator === BinaryOperator.And) {
      return evaluate(node.left, scope, source) && evaluate(node.right, scope, source);
    }

    if (node.operator === BinaryOperator.Or) {
      return evaluate(node.left, scope, source) || evaluate(node.right, scope, source);
    }

    return applyBinary(
      node.operator,
      evaluate(node.left, scope, source),
      evaluate(node.right, scope, source),
    );
  }

  if (isConditional(node)) {
    return evaluate(node.test, scope, source)
      ? evaluate(node.consequent, scope, source)
      : evaluate(node.alternate, scope, source);
  }

  if (isArray(node)) {
    return node.elements.map((element) =>
      element === null ? undefined : evaluate(element, scope, source),
    );
  }

  throw new ConditionError(`Unsupported expression "${node.type}" in condition: ${source}`);
}

function memberKey(
  node: jsep.MemberExpression,
  scope: Record<string, unknown>,
  source: string,
): string {
  if (node.computed) {
    return String(evaluate(node.property, scope, source));
  }

  if (isIdentifier(node.property)) {
    return node.property.name;
  }

  return String(evaluate(node.property, scope, source));
}

function applyBinary(operator: string, left: unknown, right: unknown): unknown {
  switch (operator) {
    case BinaryOperator.StrictEqual:
      return left === right;
    case BinaryOperator.StrictNotEqual:
      return left !== right;
    case BinaryOperator.LooseEqual:
      // eslint-disable-next-line eqeqeq
      return left == right;
    case BinaryOperator.LooseNotEqual:
      // eslint-disable-next-line eqeqeq
      return left != right;
    case BinaryOperator.LessThan:
      return compare(left, right) < 0;
    case BinaryOperator.GreaterThan:
      return compare(left, right) > 0;
    case BinaryOperator.LessThanOrEqual:
      return compare(left, right) <= 0;
    case BinaryOperator.GreaterThanOrEqual:
      return compare(left, right) >= 0;
    case BinaryOperator.Add:
      if (typeof left === 'string' || typeof right === 'string') {
        return String(left) + String(right);
      }
      return toNumber(left) + toNumber(right);
    case BinaryOperator.Subtract:
      return toNumber(left) - toNumber(right);
    case BinaryOperator.Multiply:
      return toNumber(left) * toNumber(right);
    case BinaryOperator.Divide:
      return toNumber(left) / toNumber(right);
    case BinaryOperator.Modulo:
      return toNumber(left) % toNumber(right);
    default:
      throw new ConditionError(`Operator "${operator}" is not allowed in a condition.`);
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

function isLiteral(node: jsep.Expression): node is jsep.Literal {
  return node.type === 'Literal';
}

function isIdentifier(node: jsep.Expression): node is jsep.Identifier {
  return node.type === 'Identifier';
}

function isMember(node: jsep.Expression): node is jsep.MemberExpression {
  return node.type === 'MemberExpression';
}

function isUnary(node: jsep.Expression): node is jsep.UnaryExpression {
  return node.type === 'UnaryExpression';
}

function isBinary(node: jsep.Expression): node is jsep.BinaryExpression {
  return node.type === 'BinaryExpression';
}

function isConditional(node: jsep.Expression): node is jsep.ConditionalExpression {
  return node.type === 'ConditionalExpression';
}

function isArray(node: jsep.Expression): node is jsep.ArrayExpression {
  return node.type === 'ArrayExpression';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
