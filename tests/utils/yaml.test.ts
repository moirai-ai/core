import { parseYaml } from '../../src/utils/yaml.js';
import { ValidationError } from '../../src/utils/errors.js';

describe('parseYaml', () => {
  it('parses valid YAML into a plain value', () => {
    expect(parseYaml('a: 1\nb: [x, y]\n', 'sample.yaml')).toEqual({ a: 1, b: ['x', 'y'] });
  });

  it('wraps a syntax error as a ValidationError naming the source', () => {
    expect(() => parseYaml('a: [1, 2\n', 'broken.yaml')).toThrow(ValidationError);
    expect(() => parseYaml('a: [1, 2\n', 'broken.yaml')).toThrow(/broken\.yaml/u);
  });
});
