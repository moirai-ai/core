import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { ADAPTER_CAPABILITIES, Adapter } from '../../agents/model.js';
import { SystemPromptMode } from '../../flows/model.js';
import { type MoiraiEvent } from '../../runs/model.js';
import {
  type AdapterCapabilities,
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

/** Resolved dependencies of binary resolution: the environment it reads, and how it reads it. */
interface ResolveContext {
  home: string;
  pathEnv: string;
  fileExists: (path: string) => boolean;
  listDir: (path: string) => string[];
}

/** One install layout of the application bundle: a versioned parent, and the binary inside it. */
interface BundleLocation {
  base: string;
  suffix: string;
}

/**
 * Drives the `claude` CLI: resolves its binary, maps a normalized invocation onto its headless
 * flags, and turns its stream-json output into node events. Another CLI is added as another
 * {@link CliAdapter} implementation beside this one.
 */
export class ClaudeCliAdapter implements CliAdapter {
  /** Bundle install layouts on macOS: a versioned parent, and the binary within each version. */
  static readonly #BUNDLE_LOCATIONS: readonly BundleLocation[] = [
    {
      base: 'Library/Application Support/Claude/claude-code',
      suffix: path.join('claude.app', 'Contents', 'MacOS', 'claude'),
    },
    {
      base: 'Library/Application Support/Claude/claude-code-vm',
      suffix: 'claude',
    },
  ];

  readonly id: Adapter = Adapter.ClaudeCli;
  readonly capabilities: AdapterCapabilities = ADAPTER_CAPABILITIES[Adapter.ClaudeCli];

  /**
   * Resolve the `claude` executable in priority order: an explicit override, then the newest
   * installed application bundle, then `claude` on `PATH`. Throws when nothing usable is found,
   * or when a configured override does not exist.
   */
  resolveBinary(options: ResolveBinaryOptions = {}): ResolvedBinary {
    const context: ResolveContext = {
      home: options.homeDir ?? homedir(),
      pathEnv: options.pathEnv ?? process.env.PATH ?? '',
      fileExists: options.fileExists ?? existsSync,
      listDir: options.listDir ?? ClaudeCliAdapter.#listDir,
    };
    const override = options.binPathOverride;

    if (override) {
      if (!context.fileExists(override)) {
        throw new ClaudeBinaryError(`Configured claude binary was not found at: ${override}`);
      }

      return { path: override, source: BinarySource.Override };
    }

    const bundlePath = ClaudeCliAdapter.#resolveFromBundles(context);

    if (bundlePath) return { path: bundlePath, source: BinarySource.Bundle };

    const pathBinary = ClaudeCliAdapter.#resolveFromPath(context);

    if (pathBinary) return { path: pathBinary, source: BinarySource.Path };

    throw new ClaudeBinaryError(
      'Could not resolve the claude binary. Set claude.binPath in .moirai/config.yaml, or ensure `claude` is on PATH.',
    );
  }

  /**
   * Map a normalized invocation request onto `claude` headless flags. The prompt is passed on
   * stdin (`claude -p` with no positional argument); `thinking` appends an ultrathink trigger.
   * A session the CLI may not persist is asked for with `--no-session-persistence`, which leaves
   * an interrupted node only restartable, never re-enterable.
   */
  buildInvocation(request: InvocationRequest): InvocationSpec {
    const argv = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      request.permissionMode,
    ];

    if (request.model) argv.push('--model', request.model);

    if (request.effort) argv.push('--effort', request.effort);

    if (request.systemPrompt) {
      const flag =
        request.systemPrompt.mode === SystemPromptMode.Replace
          ? '--system-prompt'
          : '--append-system-prompt';
      argv.push(flag, request.systemPrompt.text);
    }

    if (request.allowedTools?.length) {
      argv.push('--allowedTools', request.allowedTools.join(','));
    }

    if (request.mcpConfig) {
      argv.push('--mcp-config', JSON.stringify(request.mcpConfig), '--strict-mcp-config');
    }

    if (request.outputSchema) {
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

    if (request.session?.mode === SessionMode.Resume && request.session.id) {
      argv.push('--resume', request.session.id);
    }

    if (request.session?.persist === false) argv.push('--no-session-persistence');

    const stdin = request.thinking === true ? `${request.prompt}\n\nultrathink` : request.prompt;

    return { argv, stdin };
  }

  /**
   * Run one node with Claude: resolve the binary, spawn it with the built invocation, and map its
   * stream-json output into node events, returning the run summary.
   */
  async *run(
    nodeId: string,
    request: InvocationRequest,
    options: RunOptions = {},
  ): AsyncGenerator<MoiraiEvent, RunSummary> {
    const binary = this.resolveBinary(options.resolve);
    const invocation = this.buildInvocation(request);
    const stream = runProcess(
      { command: binary.path, argv: invocation.argv, env: invocation.env, stdin: invocation.stdin },
      { spawn: options.spawn, signal: options.signal },
    );

    return yield* mapClaudeStream(nodeId, stream);
  }

  /** The newest installed bundle that actually holds a binary, across the known layouts. */
  static #resolveFromBundles(context: ResolveContext): string | null {
    for (const location of ClaudeCliAdapter.#BUNDLE_LOCATIONS) {
      const parent = path.join(context.home, location.base);
      const versions = context
        .listDir(parent)
        .map((name) => ({ name, version: ClaudeCliAdapter.#parseVersion(name) }))
        .filter((entry): entry is { name: string; version: number[] } => entry.version !== null)
        .toSorted((left, right) => ClaudeCliAdapter.#compareVersions(right.version, left.version));

      for (const entry of versions) {
        const candidate = path.join(parent, entry.name, location.suffix);

        if (context.fileExists(candidate)) return candidate;
      }
    }

    return null;
  }

  /** The first `claude` on `PATH` — how npm, Volta, and Homebrew installs are found. */
  static #resolveFromPath(context: ResolveContext): string | null {
    for (const dir of context.pathEnv.split(path.delimiter)) {
      if (!dir) continue;

      const candidate = path.join(dir, 'claude');

      if (context.fileExists(candidate)) return candidate;
    }

    return null;
  }

  /** A bundle directory's version as comparable numbers, or null when it does not name one. */
  static #parseVersion(name: string): number[] | null {
    const numbers = name.split('.').map(Number);

    if (numbers.some((value) => !Number.isInteger(value))) return null;

    return numbers;
  }

  static #compareVersions(left: number[], right: number[]): number {
    const length = Math.max(left.length, right.length);

    for (let index = 0; index < length; index++) {
      const difference = (left[index] ?? 0) - (right[index] ?? 0);

      if (difference !== 0) return difference;
    }

    return 0;
  }

  /** A directory listing that treats an unreadable directory as an empty one. */
  static #listDir(directory: string): string[] {
    try {
      return readdirSync(directory);
    } catch {
      return [];
    }
  }
}

/** The Claude CLI adapter the registry hands out. */
export const claudeAdapter: CliAdapter = new ClaudeCliAdapter();
