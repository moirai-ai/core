import {
  ProcessError,
  runProcess,
  type SpawnRequest,
  type Spawner,
} from '../../src/runner/process.js';

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** A spawner backed by fixed stdout/stderr text and an exit code. */
function fakeSpawner(stdout: string, stderr: string, code: number): Spawner {
  return () => ({
    stdout: (async function* () {
      yield encode(stdout);
    })(),
    stderr: (async function* () {
      yield encode(stderr);
    })(),
    wait: () => Promise.resolve({ code, signal: null }),
    kill: () => {},
  });
}

async function collect(source: AsyncIterable<unknown>): Promise<unknown[]> {
  const values: unknown[] = [];
  for await (const value of source) values.push(value);
  return values;
}

const REQUEST: SpawnRequest = { command: 'claude', argv: ['-p'] };

describe('runProcess', () => {
  it('yields stdout as parsed NDJSON on a clean exit', async () => {
    const spawn = fakeSpawner('{"type":"a"}\n{"type":"b"}\n', '', 0);
    expect(await collect(runProcess(REQUEST, { spawn }))).toEqual([{ type: 'a' }, { type: 'b' }]);
  });

  it('throws a ProcessError with the code and stderr on a non-zero exit', async () => {
    const spawn = fakeSpawner('{"type":"a"}\n', 'boom', 1);

    await expect(collect(runProcess(REQUEST, { spawn }))).rejects.toBeInstanceOf(ProcessError);
    await expect(collect(runProcess(REQUEST, { spawn }))).rejects.toMatchObject({
      code: 1,
      stderr: 'boom',
    });
  });
});
