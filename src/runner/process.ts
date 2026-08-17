import { spawn as nodeSpawn } from 'node:child_process';

import { MoiraiError } from '../error.js';
import { parseNdjson } from './ndjson.js';

/** A process to spawn: the resolved binary, its arguments, extra env, and stdin. */
export interface SpawnRequest {
  command: string;
  argv: string[];
  env?: Record<string, string>;
  stdin?: string;
}

/** How a process ended: its exit code, or the signal that killed it. */
export interface ProcessExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** A spawned process, abstracted so it can be faked in tests. */
export interface SpawnedProcess {
  stdout: AsyncIterable<Uint8Array>;
  stderr: AsyncIterable<Uint8Array>;
  wait(): Promise<ProcessExit>;
  kill(): void;
}

/** Spawns a {@link SpawnedProcess}; injectable so `runProcess` is testable without real IO. */
export type Spawner = (request: SpawnRequest) => SpawnedProcess;

/** Options for {@link runProcess}. */
export interface RunProcessOptions {
  spawn?: Spawner;
  signal?: AbortSignal;
}

/** Thrown when an adapter process exits with a non-zero code. */
export class ProcessError extends MoiraiError {
  readonly code: number | null;
  readonly stderr: string;

  constructor(message: string, code: number | null, stderr: string) {
    super(message);
    this.code = code;
    this.stderr = stderr;
  }
}

/**
 * Run a process and yield its stdout as parsed NDJSON values. Collects stderr and, on a
 * non-zero exit, throws a {@link ProcessError} carrying the code and stderr. An `AbortSignal`
 * kills the process.
 */
export async function* runProcess(
  request: SpawnRequest,
  options: RunProcessOptions = {},
): AsyncGenerator<unknown> {
  const spawner = options.spawn ?? nodeSpawner;
  const spawned = spawner(request);

  options.signal?.addEventListener('abort', () => spawned.kill(), { once: true });

  const decoder = new TextDecoder();
  const stderrParts: string[] = [];
  const collectStderr = (async () => {
    for await (const chunk of spawned.stderr) {
      stderrParts.push(decoder.decode(chunk, { stream: true }));
    }
    stderrParts.push(decoder.decode());
  })();

  yield* parseNdjson(spawned.stdout);

  const { code } = await spawned.wait();
  await collectStderr;

  if (code !== null && code !== 0) {
    throw new ProcessError(`Process exited with code ${code}.`, code, stderrParts.join(''));
  }
}

function nodeSpawner(request: SpawnRequest): SpawnedProcess {
  const child = nodeSpawn(request.command, request.argv, {
    env: { ...process.env, ...request.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  if (!child.stdin || !child.stdout || !child.stderr) {
    throw new ProcessError('Failed to open the process stdio pipes.', null, '');
  }

  const { stdin } = child;

  if (request.stdin) stdin.write(request.stdin);
  stdin.end();

  return {
    stdout: child.stdout,
    stderr: child.stderr,
    wait: () =>
      new Promise<ProcessExit>((resolve) => {
        child.once('close', (code, signal) => resolve({ code, signal }));
      }),
    kill: () => {
      child.kill();
    },
  };
}
