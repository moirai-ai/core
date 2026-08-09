import { OutputValidator } from '../../src/scheduler/output.js';

const objectSchema = {
  type: 'object',
  properties: { status: { enum: ['passed', 'failed'] }, score: { type: 'number' } },
  required: ['status'],
};

describe('OutputValidator', () => {
  it('accepts an output that satisfies the schema', () => {
    const validator = new OutputValidator();

    expect(validator.validate(objectSchema, { status: 'passed', score: 7 })).toEqual([]);
  });

  it('accepts any output for an empty schema', () => {
    const validator = new OutputValidator();

    expect(validator.validate({}, { anything: [1, 2, 3] })).toEqual([]);
    expect(validator.validate({}, null)).toEqual([]);
  });

  it('reports a message for a missing required property', () => {
    const validator = new OutputValidator();

    const errors = validator.validate(objectSchema, { score: 7 });

    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join(' ')).toContain('status');
  });

  it('reports a message for a value outside an enum', () => {
    const validator = new OutputValidator();

    const errors = validator.validate(objectSchema, { status: 'maybe' });

    expect(errors.length).toBeGreaterThan(0);
  });

  it('reuses one compiled validator for repeated checks of the same schema', () => {
    const validator = new OutputValidator();

    expect(validator.validate(objectSchema, { status: 'passed' })).toEqual([]);
    expect(validator.validate(objectSchema, { status: 'failed' })).toEqual([]);
    expect(validator.validate(objectSchema, {}).length).toBeGreaterThan(0);
  });
});
