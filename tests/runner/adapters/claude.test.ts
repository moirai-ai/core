import path from 'node:path';

import { claudeAdapter } from '../../../src/runner/adapters/claude.js';
import { ClaudeBinaryError } from '../../../src/runner/errors.js';

const HOME = '/home/tester';
const CODE_DIR = path.posix.join(HOME, 'Library/Application Support/Claude/claude-code');
const VM_DIR = path.posix.join(HOME, 'Library/Application Support/Claude/claude-code-vm');
const BUNDLE_SUFFIX = path.posix.join('claude.app', 'Contents', 'MacOS', 'claude');

function fileExistsFrom(paths: string[]): (path: string) => boolean {
  const set = new Set(paths);
  return (path) => set.has(path);
}

function listDirFrom(entries: Record<string, string[]>): (path: string) => string[] {
  return (path) => entries[path] ?? [];
}

describe('claudeAdapter.resolveBinary', () => {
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
    const newest = path.posix.join(CODE_DIR, '2.1.219', BUNDLE_SUFFIX);

    const result = claudeAdapter.resolveBinary({
      platform: 'darwin',
      homeDir: HOME,
      pathEnv: '',
      listDir: listDirFrom({ [CODE_DIR]: ['2.1.9', '2.1.219', 'not-a-version'] }),
      fileExists: fileExistsFrom([newest, path.posix.join(CODE_DIR, '2.1.9', BUNDLE_SUFFIX)]),
    });

    expect(result).toEqual({ path: newest, source: 'bundle' });
  });

  it('falls back to the claude-code-vm layout', () => {
    const vmBinary = path.posix.join(VM_DIR, '1.0.0', 'claude');

    const result = claudeAdapter.resolveBinary({
      platform: 'darwin',
      homeDir: HOME,
      pathEnv: '',
      listDir: listDirFrom({ [CODE_DIR]: [], [VM_DIR]: ['1.0.0'] }),
      fileExists: fileExistsFrom([vmBinary]),
    });

    expect(result).toEqual({ path: vmBinary, source: 'bundle' });
  });

  it('falls back to a claude binary on PATH', () => {
    const onPath = path.posix.join('/usr/local/bin', 'claude');

    const result = claudeAdapter.resolveBinary({
      platform: 'darwin',
      homeDir: HOME,
      pathEnv: ['/usr/bin', '/usr/local/bin'].join(':'),
      listDir: listDirFrom({}),
      fileExists: fileExistsFrom([onPath]),
    });

    expect(result).toEqual({ path: onPath, source: 'path' });
  });

  it('ignores the macOS bundle layout on a platform that has none', () => {
    const onPath = path.posix.join('/usr/local/bin', 'claude');

    const result = claudeAdapter.resolveBinary({
      platform: 'linux',
      homeDir: HOME,
      pathEnv: '/usr/local/bin',
      listDir: listDirFrom({ [CODE_DIR]: ['2.1.219'] }),
      fileExists: fileExistsFrom([path.posix.join(CODE_DIR, '2.1.219', BUNDLE_SUFFIX), onPath]),
    });

    expect(result).toEqual({ path: onPath, source: 'path' });
  });

  it('tries the PATHEXT extensions on Windows', () => {
    const launcher = path.win32.join('C:\\tools\\claude', 'claude.cmd');

    const result = claudeAdapter.resolveBinary({
      platform: 'win32',
      homeDir: HOME,
      pathEnv: ['C:\\Windows', 'C:\\tools\\claude'].join(';'),
      pathExt: '.COM;.EXE;.BAT;.CMD',
      listDir: listDirFrom({}),
      fileExists: fileExistsFrom([launcher]),
    });

    expect(result).toEqual({ path: launcher, source: 'path' });
  });

  it('falls back to the default Windows extensions when PATHEXT is unset', () => {
    const launcher = path.win32.join('C:\\tools\\claude', 'claude.exe');

    const result = claudeAdapter.resolveBinary({
      platform: 'win32',
      homeDir: HOME,
      pathEnv: 'C:\\tools\\claude',
      pathExt: '',
      listDir: listDirFrom({}),
      fileExists: fileExistsFrom([launcher]),
    });

    expect(result).toEqual({ path: launcher, source: 'path' });
  });

  it('throws when nothing can be resolved', () => {
    expect(() =>
      claudeAdapter.resolveBinary({
        platform: 'darwin',
        homeDir: HOME,
        pathEnv: '/usr/bin',
        listDir: listDirFrom({}),
        fileExists: fileExistsFrom([]),
      }),
    ).toThrow(ClaudeBinaryError);
  });
});
