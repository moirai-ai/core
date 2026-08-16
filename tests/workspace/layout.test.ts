import { homedir } from 'node:os';
import path from 'node:path';

import {
  resolveAgentsPath,
  resolveConfigPath,
  parseFlowId,
  resolveFlowPath,
  resolveFlowsDir,
  MOIRAI_HOME_ENV,
  resolveMoiraiDir,
  resolveToolsPath,
  resolveUserMoiraiDir,
} from '../../src/workspace/layout.js';
import { WorkspaceError } from '../../src/workspace/workspace-error.js';

describe('layout', () => {
  it('places a workspace directory under the repository root', () => {
    const moiraiDir = resolveMoiraiDir('/repo');

    expect(moiraiDir).toBe(path.join('/repo', '.moirai'));
    expect(resolveConfigPath(moiraiDir)).toBe(path.join('/repo', '.moirai', 'config.yaml'));
    expect(resolveAgentsPath(moiraiDir)).toBe(path.join('/repo', '.moirai', 'agents.yaml'));
    expect(resolveToolsPath(moiraiDir)).toBe(path.join('/repo', '.moirai', 'tools.yaml'));
    expect(resolveFlowsDir(moiraiDir)).toBe(path.join('/repo', '.moirai', 'flows'));
  });

  it('takes the user directory from the home directory', () => {
    expect(resolveUserMoiraiDir({ homeDir: '/home/dev' })).toBe(path.join('/home/dev', '.moirai'));
  });

  it('lets MOIRAI_HOME relocate the user directory', () => {
    const previous = process.env[MOIRAI_HOME_ENV];

    process.env[MOIRAI_HOME_ENV] = '/elsewhere/moirai';

    try {
      expect(resolveUserMoiraiDir()).toBe(path.resolve('/elsewhere/moirai'));
      expect(resolveUserMoiraiDir({ moiraiHome: '/explicit' })).toBe(path.resolve('/explicit'));
    } finally {
      if (previous === undefined) {
        delete process.env[MOIRAI_HOME_ENV];
      } else {
        process.env[MOIRAI_HOME_ENV] = previous;
      }
    }
  });

  it('falls back to the running user home when nothing overrides it', () => {
    const previous = process.env[MOIRAI_HOME_ENV];

    delete process.env[MOIRAI_HOME_ENV];

    try {
      expect(resolveUserMoiraiDir()).toBe(path.join(homedir(), '.moirai'));
    } finally {
      if (previous !== undefined) process.env[MOIRAI_HOME_ENV] = previous;
    }
  });

  it('maps a flow id to a file and back', () => {
    const moiraiDir = resolveMoiraiDir('/repo');

    expect(resolveFlowPath(moiraiDir, 'build-feature')).toBe(
      path.join('/repo', '.moirai', 'flows', 'build-feature.yaml'),
    );
    expect(parseFlowId('build-feature.yaml')).toBe('build-feature');
    expect(parseFlowId('notes.md')).toBeNull();
    expect(parseFlowId('.hidden.yaml')).toBeNull();
  });

  it('refuses a flow id that could walk out of the flows directory', () => {
    const moiraiDir = resolveMoiraiDir('/repo');

    expect(() => resolveFlowPath(moiraiDir, '../../etc/passwd')).toThrow(WorkspaceError);
    expect(() => resolveFlowPath(moiraiDir, 'nested/flow')).toThrow(WorkspaceError);
    expect(() => resolveFlowPath(moiraiDir, '')).toThrow(WorkspaceError);
  });
});
