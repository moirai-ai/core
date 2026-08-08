import { evaluateCondition } from '../../src/routing/condition.js';
import { type ConditionContext } from '../../src/routing/model.js';
import { ConditionError } from '../../src/routing/errors.js';

const context: ConditionContext = {
  outputs: {
    review: { status: 'passed', issues: [] },
    verify: { score: 8 },
  },
  answers: { choose: { choice: 'option-b' } },
  input: { goal: 'ship' },
  iteration: 2,
};

describe('evaluateCondition', () => {
  it('evaluates strict equality against nested output fields', () => {
    expect(evaluateCondition("outputs.review.status === 'passed'", context)).toBe(true);
    expect(evaluateCondition("outputs.review.status === 'failed'", context)).toBe(false);
  });

  it('supports logical and relational operators', () => {
    expect(
      evaluateCondition("outputs.review.status === 'passed' && outputs.verify.score >= 8", context),
    ).toBe(true);
    expect(
      evaluateCondition("outputs.review.status === 'failed' || outputs.verify.score > 5", context),
    ).toBe(true);
  });

  it('supports arithmetic, modulo, and negation', () => {
    expect(evaluateCondition('iteration + 1 === 3', context)).toBe(true);
    expect(evaluateCondition('iteration % 2 === 0', context)).toBe(true);
    expect(evaluateCondition('!(outputs.verify.score < 5)', context)).toBe(true);
  });

  it('reads answers and input scopes', () => {
    expect(evaluateCondition("answers.choose.choice === 'option-b'", context)).toBe(true);
    expect(evaluateCondition("input.goal === 'ship'", context)).toBe(true);
  });

  it('reads the vars scope', () => {
    expect(
      evaluateCondition("vars.targetBranch === 'main'", {
        outputs: {},
        vars: { targetBranch: 'main' },
      }),
    ).toBe(true);
  });

  it('treats access through a missing branch as undefined rather than throwing', () => {
    expect(evaluateCondition("outputs.missing.status === 'passed'", context)).toBe(false);
  });

  it('rejects an empty expression', () => {
    expect(() => evaluateCondition('   ', context)).toThrow(ConditionError);
  });

  it('rejects unknown identifiers so no global scope leaks in', () => {
    expect(() => evaluateCondition('process.exit', context)).toThrow(ConditionError);
    expect(() => evaluateCondition('globalThis', context)).toThrow(ConditionError);
  });

  it('rejects function calls and assignment', () => {
    expect(() => evaluateCondition("outputs.review.status.startsWith('p')", context)).toThrow(
      ConditionError,
    );
    expect(() => evaluateCondition('iteration = 5', context)).toThrow(ConditionError);
  });
});
