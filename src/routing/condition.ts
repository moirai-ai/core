import jsep from 'jsep';

import {
  isArray,
  isBinary,
  isConditional,
  isIdentifier,
  isLiteral,
  isMember,
  isUnary,
} from './ast.js';
import { BinaryOperator, type ConditionContext, UnaryOperator } from './model.js';
import { ConditionError } from './errors.js';

/**
 * Evaluates one sandboxed edge condition against run-state. Only property access, comparison,
 * logical, and arithmetic operators are permitted — function calls, assignment, `this`, and
 * unknown identifiers are rejected, and no global scope is reachable.
 */
export class ConditionEvaluator {
  /** External operator strings narrowed to the enums, so an unlisted operator has no entry. */
  static readonly #BINARY_OPERATORS = new Map<string, BinaryOperator>(
    Object.values(BinaryOperator).map((operator): [string, BinaryOperator] => [operator, operator]),
  );

  static readonly #UNARY_OPERATORS = new Map<string, UnaryOperator>(
    Object.values(UnaryOperator).map((operator): [string, UnaryOperator] => [operator, operator]),
  );

  /** The expression as written, quoted back in every error it raises. */
  readonly #source: string;

  /** The only names the expression can reach. */
  readonly #scope: Record<string, unknown>;

  private constructor(source: string, scope: Record<string, unknown>) {
    this.#source = source;
    this.#scope = scope;
  }

  /** Evaluate an edge condition against run-state and coerce the result to a boolean. */
  static evaluate(expression: string, context: ConditionContext): boolean {
    const source = expression.trim();

    if (!source) throw new ConditionError('Condition expression is empty.');

    let ast: jsep.Expression;

    try {
      ast = jsep(source);
    } catch (cause) {
      throw new ConditionError(`Failed to parse condition: ${source}`, { cause });
    }

    const evaluator = new ConditionEvaluator(source, {
      outputs: context.outputs,
      input: context.input,
      answers: context.answers,
      vars: context.vars,
      iteration: context.iteration,
    });

    return Boolean(evaluator.#walk(ast));
  }

  /** Evaluate one node of the expression tree, recursing into the shapes it allows. */
  #walk(node: jsep.Expression): unknown {
    if (isLiteral(node)) return node.value;

    if (isIdentifier(node)) {
      if (!(node.name in this.#scope)) {
        throw new ConditionError(`Unknown identifier "${node.name}" in condition: ${this.#source}`);
      }

      return this.#scope[node.name];
    }

    if (isMember(node)) return this.#readMember(node);

    if (isUnary(node)) return this.#applyUnary(node);

    if (isBinary(node)) return this.#applyBinary(node);

    if (isConditional(node)) {
      return this.#walk(node.test) ? this.#walk(node.consequent) : this.#walk(node.alternate);
    }

    if (isArray(node)) {
      return node.elements.map((element) => (!element ? undefined : this.#walk(element)));
    }

    throw new ConditionError(`Unsupported expression "${node.type}" in condition: ${this.#source}`);
  }

  /** Read `a.b` / `a[b]`, treating a missing object as absent rather than as an error. */
  #readMember(node: jsep.MemberExpression): unknown {
    const object = this.#walk(node.object);

    if (!object) return undefined;

    const key = this.#memberKey(node);

    return ConditionEvaluator.#isIndexable(object) ? object[key] : undefined;
  }

  /** The property a member expression names, computed (`a[b]`) or written out (`a.b`). */
  #memberKey(node: jsep.MemberExpression): string {
    if (node.computed) return String(this.#walk(node.property));

    if (isIdentifier(node.property)) return node.property.name;

    return String(this.#walk(node.property));
  }

  #applyUnary(node: jsep.UnaryExpression): unknown {
    const operator = ConditionEvaluator.#UNARY_OPERATORS.get(node.operator);

    if (!operator) {
      throw new ConditionError(
        `Operator "${node.operator}" is not allowed in condition: ${this.#source}`,
      );
    }

    const argument = this.#walk(node.argument);

    if (operator === UnaryOperator.Not) return !argument;

    return operator === UnaryOperator.Negate
      ? -ConditionEvaluator.#toNumber(argument)
      : ConditionEvaluator.#toNumber(argument);
  }

  /** Apply a binary operator, short-circuiting the logical ones before both sides are needed. */
  #applyBinary(node: jsep.BinaryExpression): unknown {
    const operator = ConditionEvaluator.#BINARY_OPERATORS.get(node.operator);

    if (!operator) {
      throw new ConditionError(
        `Operator "${node.operator}" is not allowed in condition: ${this.#source}`,
      );
    }

    if (operator === BinaryOperator.And) return this.#walk(node.left) && this.#walk(node.right);

    if (operator === BinaryOperator.Or) return this.#walk(node.left) || this.#walk(node.right);

    return ConditionEvaluator.#combine(operator, this.#walk(node.left), this.#walk(node.right));
  }

  static #combine(operator: BinaryOperator, left: unknown, right: unknown): unknown {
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
        return ConditionEvaluator.#compare(left, right) < 0;
      case BinaryOperator.GreaterThan:
        return ConditionEvaluator.#compare(left, right) > 0;
      case BinaryOperator.LessThanOrEqual:
        return ConditionEvaluator.#compare(left, right) <= 0;
      case BinaryOperator.GreaterThanOrEqual:
        return ConditionEvaluator.#compare(left, right) >= 0;
      case BinaryOperator.Add:
        if (typeof left === 'string' || typeof right === 'string') {
          return String(left) + String(right);
        }
        return ConditionEvaluator.#toNumber(left) + ConditionEvaluator.#toNumber(right);
      case BinaryOperator.Subtract:
        return ConditionEvaluator.#toNumber(left) - ConditionEvaluator.#toNumber(right);
      case BinaryOperator.Multiply:
        return ConditionEvaluator.#toNumber(left) * ConditionEvaluator.#toNumber(right);
      case BinaryOperator.Divide:
        return ConditionEvaluator.#toNumber(left) / ConditionEvaluator.#toNumber(right);
      case BinaryOperator.Modulo:
        return ConditionEvaluator.#toNumber(left) % ConditionEvaluator.#toNumber(right);
      case BinaryOperator.And:
      case BinaryOperator.Or:
        throw new ConditionError(`Logical operator "${operator}" short-circuits before combining.`);
      default:
        throw new ConditionError(`Unknown binary operator: ${operator}.`);
    }
  }

  /** Order two values: numerically when both are numbers, by text otherwise. */
  static #compare(left: unknown, right: unknown): number {
    if (typeof left === 'number' && typeof right === 'number') return left - right;

    const leftText = String(left);
    const rightText = String(right);

    if (leftText < rightText) return -1;

    return leftText > rightText ? 1 : 0;
  }

  static #toNumber(value: unknown): number {
    return typeof value === 'number' ? value : Number(value);
  }

  /** Whether a value can be read by key. Arrays count: `outputs.items[0]` has to keep working. */
  static #isIndexable(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
  }
}
