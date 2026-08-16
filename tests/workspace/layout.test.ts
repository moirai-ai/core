import { homedir } from 'node:os';
import path from 'node:path';

import {
  agentsPathOf,
  configPathOf,
  flowIdOf,
  flowPathOf,
  flowsDirOf,
  MOIRAI_HOME_ENV,
  moiraiDirOf,
  toolsPathOf,
  userMoiraiDir,
} from '../../src/workspace/layout.js';
import { WorkspaceError } from '../../src/workspace/workspace-error.js';

describe('layout', () => {
  it('places a workspace directory under the repository root', () => {
    const moiraiDir = moiraiDirOf('/repo');

    expect(moiraiDir).toBe(path.join('/repo', '.moirai'));
    expect(configPathOf(moiraiDir)).toBe(path.join('/repo', '.moirai', 'config.yaml'));
    expect(agentsPathOf(moiraiDir)).toBe(path.join('/repo', '.moirai', 'agents.yaml'));
    expect(toolsPathOf(moiraiDir)).toBe(path.join('/repo', '.moirai', 'tools.yaml'));
    expect(flowsDirOf(moiraiDir)).toBe(path.join('/repo', '.moirai', 'flows'));
  });

  it('takes the user directory from the home directory', () => {
    expect(userMoiraiDir({ homeDir: '/home/dev' })).toBe(path.join('/home/dev', '.moirai'));
  });

  it('lets MOIRAI_HOME relocate the user directory', () => {
    const previous = process.env[MOIRAI_HOME_ENV];

    process.env[MOIRAI_HOME_ENV] = '/elsewhere/moirai';

    try {
      expect(userMoiraiDir()).toBe(path.resolve('/elsewhere/moirai'));
      expect(userMoiraiDir({ moiraiHome: '/explicit' })).toBe(path.resolve('/explicit'));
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
      expect(userMoiraiDir()).toBe(path.join(homedir(), '.moirai'));
    } finally {
      if (previous !== undefined) process.env[MOIRAI_HOME_ENV] = previous;
    }
  });

  it('maps a flow id to a file and back', () => {
    const moiraiDir = moiraiDirOf('/repo');

    expect(flowPathOf(moiraiDir, 'build-feature')).toBe(
      path.join('/repo', '.moirai', 'flows', 'build-feature.yaml'),
    );
    expect(flowIdOf('build-feature.yaml')).toBe('build-feature');
    expect(flowIdOf('notes.md')).toBeNull();
    expect(flowIdOf('.hidden.yaml')).toBeNull();
  });

  it('refuses a flow id that could walk out of the flows directory', () => {
    const moiraiDir = moiraiDirOf('/repo');

    expect(() => flowPathOf(moiraiDir, '../../etc/passwd')).toThrow(WorkspaceError);
    expect(() => flowPathOf(moiraiDir, 'nested/flow')).toThrow(WorkspaceError);
    expect(() => flowPathOf(moiraiDir, '')).toThrow(WorkspaceError);
  });
});
