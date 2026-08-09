import { parseDotenv, buildEnvLookup, interpolate, resolveVars } from '../../src/config/env.js';
import { EnvSource } from '../../src/config/model.js';
import { ConfigError } from '../../src/config/errors.js';

describe('parseDotenv', () => {
  it('parses assignments, comments, blank lines, export prefix, and quotes', () => {
    const content = [
      '# a comment',
      '',
      'PLAIN=value',
      'export EXPORTED=exported-value',
      'QUOTED="with spaces"',
      "SINGLE='single quoted'",
      'no_equals_here',
      'EMPTY_KEY_IGNORED',
      '=missing-key',
    ].join('\n');

    expect(parseDotenv(content)).toEqual({
      PLAIN: 'value',
      EXPORTED: 'exported-value',
      QUOTED: 'with spaces',
      SINGLE: 'single quoted',
    });
  });
});

describe('buildEnvLookup', () => {
  it('lets the dotenv file win by default', () => {
    const envLookup = buildEnvLookup({
      dotenv: { SHARED: 'from-dotenv', ONLY_DOTENV: 'x' },
      processEnv: { SHARED: 'from-process', ONLY_PROCESS: 'y' },
    });

    expect(envLookup).toEqual({ SHARED: 'from-dotenv', ONLY_DOTENV: 'x', ONLY_PROCESS: 'y' });
  });

  it('honors a flipped precedence so the process env wins', () => {
    const envLookup = buildEnvLookup({
      dotenv: { SHARED: 'from-dotenv' },
      processEnv: { SHARED: 'from-process' },
      precedence: [EnvSource.Process, EnvSource.Dotenv],
    });

    expect(envLookup.SHARED).toBe('from-process');
  });

  it('ignores sources omitted from the precedence list', () => {
    const envLookup = buildEnvLookup({
      dotenv: { A: 'dotenv' },
      processEnv: { A: 'process', B: 'process' },
      precedence: [EnvSource.Dotenv],
    });

    expect(envLookup).toEqual({ A: 'dotenv' });
  });

  it('skips undefined process values', () => {
    const envLookup = buildEnvLookup({ processEnv: { DEFINED: 'yes', MISSING: undefined } });
    expect(envLookup).toEqual({ DEFINED: 'yes' });
  });
});

describe('interpolate', () => {
  it('replaces references, applies defaults, and records missing names', () => {
    const context = { envLookup: { HOST: 'localhost' }, missingNames: new Set<string>() };

    expect(interpolate('http://${env:HOST}:${env:PORT:-5432}', context)).toBe(
      'http://localhost:5432',
    );
    expect(interpolate('${env:SECRET}', context)).toBe('');
    expect([...context.missingNames]).toEqual(['SECRET']);
  });
});

describe('resolveVars', () => {
  it('interpolates strings and passes non-strings through', () => {
    const resolved = resolveVars(
      { name: 'moirai', dbUrl: '${env:DATABASE_URL}', retries: 3, enabled: true },
      { DATABASE_URL: 'postgres://db' },
    );

    expect(resolved).toEqual({
      name: 'moirai',
      dbUrl: 'postgres://db',
      retries: 3,
      enabled: true,
    });
  });

  it('throws a ConfigError listing every unresolved reference', () => {
    expect(() => resolveVars({ a: '${env:MISSING_A}', b: '${env:MISSING_B}' }, {})).toThrow(
      ConfigError,
    );
  });
});
