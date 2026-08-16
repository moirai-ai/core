import jsep from 'jsep';

import { BinaryOperator, type ConditionContext, UnaryOperator } from './model.js';
import { ConditionError } from './errors.js';

/** State threaded through evaluation: the resolved scope and the source expression. */
interface EvaluationContext {
  scope: Record<string, unknown>;
  source: string;
}

const BINARY_OPERATORS = new Map<string, BinaryOperator>(
  Object.values(BinaryOperator).map((operator): [string, BinaryOperator] => [operator, operator]),
);

const UNARY_OPERATORS = new Map<string, UnaryOperator>(
  Object.values(UnaryOperator).map((operator): [string, UnaryOperator] => [operator, operator]),
);

/**
 * Evaluate a sandboxed edge condition against run-state and coerce the result to
 * a boolean. Only property access, comparison, logical, and arithmetic operators
 * are permitted — function calls, assignment, `this`, and unknown identifiers are
 * rejected, and no global scope is reachable.
 */
export function evaluateCondition(expression: string, context: ConditionContext): boolean {
  const source = expression.trim();

  if (!source) throw new ConditionError('Condition expression is empty.');

  let ast: jsep.Expression;

  try {
    ast = jsep(source);
  } catch (cause) {
    throw new ConditionError(`Failed to parse condition: ${source}`, { cause });
  }

  const evaluation: EvaluationContext = {
    scope: {
      outputs: context.outputs,
      input: context.input,
      answers: context.answers,
      vars: context.vars,
      iteration: context.iteration,
    },
    source,
  };

  return Boolean(evaluate(ast, evaluation));
}

function evaluate(node: jsep.Expression, context: EvaluationContext): unknown {
  if (isLiteral(node)) return node.value;

  if (isIdentifier(node)) {
    if (!(node.name in context.scope)) {
      throw new ConditionError(`Unknown identifier "${node.name}" in condition: ${context.source}`);
    }

    return context.scope[node.name];
  }

  if (isMember(node)) {
    const object = evaluate(node.object, context);

    if (!object) return undefined;

    const key = memberKey(node, context);

    return isIndexable(object) ? object[key] : undefined;
  }

  if (isUnary(node)) {
    const operator = UNARY_OPERATORS.get(node.operator);

    if (!operator) {
      throw new ConditionError(
        `Operator "${node.operator}" is not allowed in condition: ${context.source}`,
      );
    }

    const argument = evaluate(node.argument, context);

    if (operator === UnaryOperator.Not) return !argument;

    return operator === UnaryOperator.Negate ? -toNumber(argument) : toNumber(argument);
  }

  if (isBinary(node)) {
    const operator = BINARY_OPERATORS.get(node.operator);

    if (!operator) {
      throw new ConditionError(
        `Operator "${node.operator}" is not allowed in condition: ${context.source}`,
      );
    }

    if (operator === BinaryOperator.And) {
      return evaluate(node.left, context) && evaluate(node.right, context);
    }

    if (operator === BinaryOperator.Or) {
      return evaluate(node.left, context) || evaluate(node.right, context);
    }

    return applyBinary(operator, evaluate(node.left, context), evaluate(node.right, context));
  }

  if (isConditional(node)) {
    return evaluate(node.test, context)
      ? evaluate(node.consequent, context)
      : evaluate(node.alternate, context);
  }

  if (isArray(node)) {
    return node.elements.map((element) => (!element ? undefined : evaluate(element, context)));
  }

  throw new ConditionError(`Unsupported expression "${node.type}" in condition: ${context.source}`);
}

function memberKey(node: jsep.MemberExpression, context: EvaluationContext): string {
  if (node.computed) return String(evaluate(node.property, context));

  if (isIdentifier(node.property)) return node.property.name;

  return String(evaluate(node.property, context));
}

function applyBinary(operator: BinaryOperator, left: unknown, right: unknown): unknown {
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
    case BinaryOperator.And:
    case BinaryOperator.Or:
      throw new ConditionError(`Logical operator "${operator}" is handled before applyBinary.`);
    default:
      throw new ConditionError(`Unknown binary operator: ${operator}.`);
  }
}

function compare(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right;

  const leftText = String(left);
  const rightText = String(right);

  if (leftText < rightText) return -1;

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

/** Whether a value can be read by key. Arrays count: `outputs.items[0]` has to keep working. */
function isIndexable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
