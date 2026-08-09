import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { ADAPTER_CAPABILITIES, Adapter } from '../../agents/model.js';
import {
  BinarySource,
  type CliAdapter,
  type ResolveBinaryOptions,
  type ResolvedBinary,
} from '../adapter.js';
import { ClaudeBinaryError } from '../errors.js';

/** Resolved dependencies shared by the internal resolution helpers. */
interface ResolveContext {
  home: string;
  pathEnv: string;
  fileExists: (path: string) => boolean;
  listDir: (path: string) => string[];
}

/** Bundle install layouts on macOS, each a versioned parent plus a binary suffix. */
const BUNDLE_LOCATIONS = [
  {
    base: 'Library/Application Support/Claude/claude-code',
    suffix: path.join('claude.app', 'Contents', 'MacOS', 'claude'),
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
export function resolveClaudeBinary(options: ResolveBinaryOptions = {}): ResolvedBinary {
  const context: ResolveContext = {
    home: options.homeDir ?? homedir(),
    pathEnv: options.pathEnv ?? process.env.PATH ?? '',
    fileExists: options.fileExists ?? existsSync,
    listDir: options.listDir ?? safeListDir,
  };
  const override = options.binPathOverride;

  if (override !== undefined && override !== null && override !== '') {
    if (!context.fileExists(override)) {
      throw new ClaudeBinaryError(`Configured claude binary was not found at: ${override}`);
    }

    return { path: override, source: BinarySource.Override };
  }

  const bundlePath = resolveFromBundles(context);

  if (bundlePath !== null) return { path: bundlePath, source: BinarySource.Bundle };

  const pathBinary = resolveFromPath(context);

  if (pathBinary !== null) return { path: pathBinary, source: BinarySource.Path };

  throw new ClaudeBinaryError(
    'Could not resolve the claude binary. Set claude.binPath in .moirai/config.yaml, or ensure `claude` is on PATH.',
  );
}

/** The Claude CLI adapter: routes to `claude` and declares its capabilities. */
export const claudeAdapter: CliAdapter = {
  id: Adapter.ClaudeCli,
  capabilities: ADAPTER_CAPABILITIES[Adapter.ClaudeCli],
  resolveBinary: resolveClaudeBinary,
};

function resolveFromBundles(context: ResolveContext): string | null {
  for (const location of BUNDLE_LOCATIONS) {
    const parent = path.join(context.home, location.base);
    const versions = context
      .listDir(parent)
      .map((name) => ({ name, version: parseVersion(name) }))
      .filter((entry): entry is { name: string; version: number[] } => entry.version !== null)
      .toSorted((a, b) => compareVersions(b.version, a.version));

    for (const entry of versions) {
      const candidate = path.join(parent, entry.name, location.suffix);

      if (context.fileExists(candidate)) return candidate;
    }
  }

  return null;
}

function resolveFromPath(context: ResolveContext): string | null {
  for (const dir of context.pathEnv.split(path.delimiter)) {
    if (dir === '') continue;

    const candidate = path.join(dir, 'claude');

    if (context.fileExists(candidate)) return candidate;
  }

  return null;
}

function parseVersion(name: string): number[] | null {
  const parts = name.split('.');
  const numbers = parts.map(Number);

  if (numbers.some((value) => !Number.isInteger(value))) return null;

  return numbers;
}

function compareVersions(left: number[], right: number[]): number {
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);

    if (difference !== 0) return difference;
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
