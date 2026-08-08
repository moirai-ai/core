import { parseConfig } from '../../src/config/parse.js';
import { parseAgents } from '../../src/agents/parse.js';
import { parseTools } from '../../src/tools/parse.js';
import { ValidationError } from '../../src/utils/errors.js';

describe('parseConfig', () => {
  it('fills defaults for a minimal config', () => {
    const config = parseConfig('version: 1\n');

    expect(config.claude.permissionMode).toBe('default');
    expect(config.defaults).toEqual({ agent: 'claude', model: 'sonnet', effort: 'medium' });
    expect(config.env.precedence).toEqual(['dotenv', 'process']);
    expect(config.env.dotenvPath).toBe('.moirai/.env');
    expect(config.resume.enabled).toBe(true);
    expect(config.vars).toEqual({});
  });

  it('parses declared vars', () => {
    const config = parseConfig('version: 1\nvars:\n  projectName: moirai\n  retries: 3\n');
    expect(config.vars).toEqual({ projectName: 'moirai', retries: 3 });
  });

  it('rejects an unknown effort value', () => {
    expect(() => parseConfig('version: 1\ndefaults:\n  effort: turbo\n')).toThrow(ValidationError);
  });

  it('rejects an unsupported version', () => {
    expect(() => parseConfig('version: 2\n')).toThrow(ValidationError);
  });

  it('rejects unknown keys', () => {
    expect(() => parseConfig('version: 1\nunknownKey: true\n')).toThrow(/unknownKey/u);
  });

  it('rejects unknown nested keys', () => {
    expect(() => parseConfig('version: 1\ndefaults:\n  bogus: 1\n')).toThrow(/bogus/u);
  });
});

describe('parseAgents', () => {
  it('parses an agent registry and defaults builtinTools', () => {
    const file = parseAgents(
      'version: 1\nagents:\n  - id: claude\n    adapter: claude-cli\n    defaults:\n      model: sonnet\n      effort: high\n',
    );

    expect(file.agents).toHaveLength(1);
    expect(file.agents[0].id).toBe('claude');
    expect(file.agents[0].binPath).toBeNull();
    expect(file.agents[0].builtinTools).toEqual([]);
  });
});

describe('parseTools', () => {
  it('accepts an http server with a url', () => {
    const file = parseTools(
      'version: 1\ntools:\n  - id: search\n    kind: mcp\n    compatibleAgents: [claude]\n    server:\n      name: web\n      transport: http\n      url: http://localhost:9000\n',
    );

    expect(file.tools[0].server.transport).toBe('http');
  });

  it('rejects a stdio server without a command', () => {
    expect(() =>
      parseTools(
        'version: 1\ntools:\n  - id: sql\n    kind: mcp\n    compatibleAgents: [claude]\n    server:\n      name: sql\n      transport: stdio\n',
      ),
    ).toThrow(/command/u);
  });
});
