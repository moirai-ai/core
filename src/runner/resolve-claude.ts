import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

import { ClaudeBinaryError } from '../errors/index.js';

/** Injectable dependencies, primarily so resolution is testable without a real filesystem. */
export interface ResolveClaudeOptions {
  /** Explicit binary path (from `config.claude.binPath`); takes precedence over autodetection. */
  binPathOverride?: string | null;
  homeDir?: string;
  pathEnv?: string;
  fileExists?: (path: string) => boolean;
  listDir?: (path: string) => string[];
}

/** A resolved `claude` binary and how it was found. */
export interface ResolvedClaude {
  path: string;
  source: 'override' | 'bundle' | 'path';
}

/** Bundle install layouts on macOS, each a versioned parent plus a binary suffix. */
const BUNDLE_LOCATIONS = [
  {
    base: 'Library/Application Support/Claude/claude-code',
    suffix: join('claude.app', 'Contents', 'MacOS', 'claude'),
  },
  {
    base: 'Library/Application Support/Claude/claude-code-vm',
    suffix: 'claude',
  },
];

/**
 * Resolve the `claude` executable in priority order: an explicit override, then the
 * newest installed application bundle, then `claude` on `PATH`. Throws when nothing
 * usable is found, or when a configured override does not exist.
 */
export function resolveClaudeBinary(options: ResolveClaudeOptions = {}): ResolvedClaude {
  const fileExists = options.fileExists ?? existsSync;
  const listDir = options.listDir ?? safeListDir;
  const home = options.homeDir ?? homedir();
  const pathEnv = options.pathEnv ?? process.env.PATH ?? '';
  const override = options.binPathOverride;

  if (override !== undefined && override !== null && override !== '') {
    if (!fileExists(override)) {
      throw new ClaudeBinaryError(`Configured claude binary was not found at: ${override}`);
    }

    return { path: override, source: 'override' };
  }

  const bundlePath = resolveFromBundles(home, fileExists, listDir);

  if (bundlePath !== null) {
    return { path: bundlePath, source: 'bundle' };
  }

  const pathBinary = resolveFromPath(pathEnv, fileExists);

  if (pathBinary !== null) {
    return { path: pathBinary, source: 'path' };
  }

  throw new ClaudeBinaryError(
    'Could not resolve the claude binary. Set claude.binPath in .moirai/config.yaml, or ensure `claude` is on PATH.',
  );
}

function resolveFromBundles(
  home: string,
  fileExists: (path: string) => boolean,
  listDir: (path: string) => string[],
): string | null {
  for (const location of BUNDLE_LOCATIONS) {
    const parent = join(home, location.base);
    const versions = listDir(parent)
      .map((name) => ({ name, version: parseVersion(name) }))
      .filter((entry): entry is { name: string; version: number[] } => entry.version !== null)
      .sort((a, b) => compareVersions(b.version, a.version));

    for (const entry of versions) {
      const candidate = join(parent, entry.name, location.suffix);

      if (fileExists(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function resolveFromPath(pathEnv: string, fileExists: (path: string) => boolean): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (dir === '') {
      continue;
    }

    const candidate = join(dir, 'claude');

    if (fileExists(candidate)) {
      return candidate;
    }
  }

  return null;
}

function parseVersion(name: string): number[] | null {
  const parts = name.split('.');
  const numbers = parts.map((part) => Number(part));

  if (numbers.some((value) => !Number.isInteger(value))) {
    return null;
  }

  return numbers;
}

function compareVersions(left: number[], right: number[]): number {
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}

function safeListDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}
