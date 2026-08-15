import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { ADAPTER_CAPABILITIES, Adapter } from '../../agents/model.js';
import { SystemPromptMode } from '../../flows/model.js';
import { type MoiraiEvent } from '../../runs/model.js';
import {
  BinarySource,
  type CliAdapter,
  type InvocationRequest,
  type InvocationSpec,
  type ResolveBinaryOptions,
  type ResolvedBinary,
  type RunOptions,
  type RunSummary,
  SessionMode,
} from '../adapter.js';
import { ClaudeBinaryError } from '../errors.js';
import { runProcess } from '../process.js';
import { mapClaudeStream } from './claude-events.js';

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

/**
 * Map a normalized invocation request onto `claude` headless flags. The prompt is passed on
 * stdin (`claude -p` with no positional argument); `thinking` appends an ultrathink trigger.
 */
export function buildClaudeInvocation(request: InvocationRequest): InvocationSpec {
  const argv = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    request.permissionMode,
  ];

  if (request.model !== undefined) argv.push('--model', request.model);

  if (request.effort !== undefined) argv.push('--effort', request.effort);

  if (request.systemPrompt !== undefined) {
    const flag =
      request.systemPrompt.mode === SystemPromptMode.Replace
        ? '--system-prompt'
        : '--append-system-prompt';
    argv.push(flag, request.systemPrompt.text);
  }

  if (request.allowedTools !== undefined && request.allowedTools.length > 0) {
    argv.push('--allowedTools', request.allowedTools.join(','));
  }

  if (request.mcpConfig !== undefined) {
    argv.push('--mcp-config', JSON.stringify(request.mcpConfig), '--strict-mcp-config');
  }

  if (request.outputSchema !== undefined) {
    argv.push('--json-schema', JSON.stringify(request.outputSchema));
  }

  if (request.guards?.maxBudgetUsd !== undefined) {
    argv.push('--max-budget-usd', String(request.guards.maxBudgetUsd));
  }

  if (request.guards?.maxTurns !== undefined) {
    argv.push('--max-turns', String(request.guards.maxTurns));
  }

  for (const dir of request.addDirs ?? []) {
    argv.push('--add-dir', dir);
  }

  if (request.session?.mode === SessionMode.Resume && request.session.id !== undefined) {
    argv.push('--resume', request.session.id);
  }

  // Without persisted sessions an interrupted node can only be restarted, never re-entered.
  if (request.session?.persist === false) argv.push('--no-session-persistence');

  const stdin = request.thinking === true ? `${request.prompt}\n\nultrathink` : request.prompt;

  return { argv, stdin };
}

/**
 * Run one node with Claude: resolve the binary, spawn it with the built invocation, and map
 * its stream-json output into node events, returning the run summary.
 */
export async function* runClaude(
  nodeId: string,
  request: InvocationRequest,
  options: RunOptions = {},
): AsyncGenerator<MoiraiEvent, RunSummary> {
  const binary = resolveClaudeBinary(options.resolve);
  const invocation = buildClaudeInvocation(request);
  const stream = runProcess(
    { command: binary.path, argv: invocation.argv, env: invocation.env, stdin: invocation.stdin },
    { spawn: options.spawn, signal: options.signal },
  );

  return yield* mapClaudeStream(nodeId, stream);
}

/** The Claude CLI adapter: routes to `claude` and declares its capabilities. */
export const claudeAdapter: CliAdapter = {
  id: Adapter.ClaudeCli,
  capabilities: ADAPTER_CAPABILITIES[Adapter.ClaudeCli],
  resolveBinary: resolveClaudeBinary,
  buildInvocation: buildClaudeInvocation,
  run: runClaude,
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
