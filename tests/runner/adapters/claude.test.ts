import { join } from 'node:path';

import { claudeAdapter } from '../../../src/runner/adapters/claude.js';
import { ClaudeBinaryError } from '../../../src/runner/errors.js';

const HOME = '/home/tester';
const CODE_DIR = join(HOME, 'Library/Application Support/Claude/claude-code');
const VM_DIR = join(HOME, 'Library/Application Support/Claude/claude-code-vm');
const BUNDLE_SUFFIX = join('claude.app', 'Contents', 'MacOS', 'claude');

function fileExistsFrom(paths: string[]): (path: string) => boolean {
  const set = new Set(paths);
  return (path) => set.has(path);
}

function listDirFrom(entries: Record<string, string[]>): (path: string) => string[] {
  return (path) => entries[path] ?? [];
}

describe('resolveClaudeBinary', () => {
  it('uses an explicit override when the file exists', () => {
    const result = claudeAdapter.resolveBinary({
      binPathOverride: '/opt/claude',
      fileExists: fileExistsFrom(['/opt/claude']),
    });

    expect(result).toEqual({ path: '/opt/claude', source: 'override' });
  });

  it('throws when the override does not exist', () => {
    expect(() =>
      claudeAdapter.resolveBinary({
        binPathOverride: '/opt/claude',
        fileExists: fileExistsFrom([]),
      }),
    ).toThrow(ClaudeBinaryError);
  });

  it('picks the newest bundle by numeric version, not lexical order', () => {
    const newest = join(CODE_DIR, '2.1.219', BUNDLE_SUFFIX);

    const result = claudeAdapter.resolveBinary({
      homeDir: HOME,
      pathEnv: '',
      listDir: listDirFrom({ [CODE_DIR]: ['2.1.9', '2.1.219', 'not-a-version'] }),
      fileExists: fileExistsFrom([newest, join(CODE_DIR, '2.1.9', BUNDLE_SUFFIX)]),
    });

    expect(result).toEqual({ path: newest, source: 'bundle' });
  });

  it('falls back to the claude-code-vm layout', () => {
    const vmBinary = join(VM_DIR, '1.0.0', 'claude');

    const result = claudeAdapter.resolveBinary({
      homeDir: HOME,
      pathEnv: '',
      listDir: listDirFrom({ [CODE_DIR]: [], [VM_DIR]: ['1.0.0'] }),
      fileExists: fileExistsFrom([vmBinary]),
    });

    expect(result).toEqual({ path: vmBinary, source: 'bundle' });
  });

  it('falls back to a claude binary on PATH', () => {
    const onPath = join('/usr/local/bin', 'claude');

    const result = claudeAdapter.resolveBinary({
      homeDir: HOME,
      pathEnv: ['/usr/bin', '/usr/local/bin'].join(':'),
      listDir: listDirFrom({}),
      fileExists: fileExistsFrom([onPath]),
    });

    expect(result).toEqual({ path: onPath, source: 'path' });
  });

  it('throws when nothing can be resolved', () => {
    expect(() =>
      claudeAdapter.resolveBinary({
        homeDir: HOME,
        pathEnv: '/usr/bin',
        listDir: listDirFrom({}),
        fileExists: fileExistsFrom([]),
      }),
    ).toThrow(ClaudeBinaryError);
  });
});
