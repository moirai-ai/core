import {
  renderTemplate,
  resolveReference,
  type TemplateContext,
} from '../../src/templating/render.js';

const context: TemplateContext = {
  outputs: {
    implement: { diff: 'a-diff', files: ['x.ts', 'y.ts'] },
    review: { status: 'passed', score: 7, blocking: false, note: null },
  },
  vars: { branch: 'main', retries: 3 },
  answers: { pick: 'option-b' },
  input: { goal: 'ship', tags: ['fast'] },
};

describe('resolveReference', () => {
  it('reads a nested output value', () => {
    expect(resolveReference('outputs.implement.diff', context)).toBe('a-diff');
  });

  it('indexes into an array', () => {
    expect(resolveReference('outputs.implement.files.1', context)).toBe('y.ts');
  });

  it('reads vars and answers', () => {
    expect(resolveReference('vars.branch', context)).toBe('main');
    expect(resolveReference('answers.pick', context)).toBe('option-b');
  });

  it('reads the whole input and a nested input path', () => {
    expect(resolveReference('input', context)).toEqual({ goal: 'ship', tags: ['fast'] });
    expect(resolveReference('input.goal', context)).toBe('ship');
  });

  it('returns a resolved null value', () => {
    expect(resolveReference('outputs.review.note', context)).toBeNull();
  });

  it('resolves an absent segment, unknown root, or out-of-range index to null', () => {
    expect(resolveReference('outputs.review.missing', context)).toBeNull();
    expect(resolveReference('nope.here', context)).toBeNull();
    expect(resolveReference('outputs.implement.files.9', context)).toBeNull();
  });
});

describe('renderTemplate', () => {
  it('interpolates scalars, JSON for structures, and "null" for null', () => {
    const text = renderTemplate(
      'branch={{ vars.branch }} score={{outputs.review.score}} blocking={{ outputs.review.blocking }} files={{ outputs.implement.files }} note={{ outputs.review.note }}',
      context,
    );

    expect(text).toBe('branch=main score=7 blocking=false files=["x.ts","y.ts"] note=null');
  });

  it('leaves text without references untouched', () => {
    expect(renderTemplate('no refs here', context)).toBe('no refs here');
  });

  it('renders an absent reference as "null" rather than throwing', () => {
    expect(renderTemplate('{{ outputs.missing.one }} and {{ vars.absent }}', context)).toBe(
      'null and null',
    );
  });
});
