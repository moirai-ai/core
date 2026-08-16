import type jsep from 'jsep';

/**
 * Narrowing predicates for the `jsep` expression tree. `jsep` types every node as the same
 * `Expression`, so the evaluator asks these which shape it is holding before reading its fields.
 */
export function isLiteral(node: jsep.Expression): node is jsep.Literal {
  return node.type === 'Literal';
}

export function isIdentifier(node: jsep.Expression): node is jsep.Identifier {
  return node.type === 'Identifier';
}

export function isMember(node: jsep.Expression): node is jsep.MemberExpression {
  return node.type === 'MemberExpression';
}

export function isUnary(node: jsep.Expression): node is jsep.UnaryExpression {
  return node.type === 'UnaryExpression';
}

export function isBinary(node: jsep.Expression): node is jsep.BinaryExpression {
  return node.type === 'BinaryExpression';
}

export function isConditional(node: jsep.Expression): node is jsep.ConditionalExpression {
  return node.type === 'ConditionalExpression';
}

export function isArray(node: jsep.Expression): node is jsep.ArrayExpression {
  return node.type === 'ArrayExpression';
}
