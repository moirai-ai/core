import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { FileRunStore, type RunHistoryLocation } from '../../src/history/file-store.js';
import { HistoryError } from '../../src/history/history-error.js';
import {
  RUN_SNAPSHOT_SCHEMA,
  type RunSnapshot,
  SNAPSHOT_VERSION,
} from '../../src/history/model.js';
import { EventType, NodeState, RunStatus } from '../../src/runs/model.js';

function checkpoint(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return RUN_SNAPSHOT_SCHEMA.parse({
    version: SNAPSHOT_VERSION,
    runId: 'run-1',
    flowId: 'f',
    vars: {},
    nodes: { a: { state: NodeState.Running, iteration: 1 } },
    signals: {},
    pauses: [],
    sessions: [],
    totals: { usd: 0, ms: 0, nodes: 0 },
    ...overrides,
  });
}

describe('FileRunStore', () => {
  let location: RunHistoryLocation;

  beforeEach(async () => {
    location = { dir: await mkdtemp(path.join(tmpdir(), 'moirai-')), flowId: 'f', runId: 'run-1' };
  });

  afterEach(async () => {
    await rm(location.dir, { recursive: true, force: true });
  });

  it('appends events as one JSON line each, in order', async () => {
    const store = await FileRunStore.open(location);

    await store.append({ type: EventType.RunStarted, runId: 'run-1', flowId: 'f' });
    await store.append({ type: EventType.NodeToken, nodeId: 'a', text: 'hello' });
    await store.close();

    const lines = (
      await readFile(path.join(FileRunStore.resolveRunDir(location), 'events.jsonl'), 'utf8')
    )
      .split('\n')
      .filter(Boolean)
      .map((line): unknown => JSON.parse(line));

    expect(lines).toEqual([
      { type: EventType.RunStarted, runId: 'run-1', flowId: 'f' },
      { type: EventType.NodeToken, nodeId: 'a', text: 'hello' },
    ]);
  });

  it('reads back the checkpoint it wrote', async () => {
    const store = await FileRunStore.open(location);
    const snapshot = checkpoint({ sessions: ['sess-1'], totals: { usd: 1.5, ms: 20, nodes: 1 } });

    await store.save(snapshot);
    await store.close();

    expect(await FileRunStore.read(location)).toEqual(snapshot);
  });

  it('collapses a burst of checkpoints into the newest state, leaving no temporary file', async () => {
    const store = await FileRunStore.open(location);

    await Promise.all([
      store.save(checkpoint({ totals: { usd: 1, ms: 1, nodes: 1 } })),
      store.save(checkpoint({ totals: { usd: 2, ms: 2, nodes: 2 } })),
      store.save(checkpoint({ totals: { usd: 3, ms: 3, nodes: 3 } })),
    ]);
    await store.close();

    const written = await FileRunStore.read(location);

    expect(written.totals).toEqual({ usd: 3, ms: 3, nodes: 3 });
    expect(await readdir(FileRunStore.resolveRunDir(location))).toEqual(
      expect.not.arrayContaining(['state.json.tmp']),
    );
  });

  it('keeps checkpointing after the run is picked back up', async () => {
    const first = await FileRunStore.open(location);

    await first.save(checkpoint({ totals: { usd: 1, ms: 10, nodes: 1 } }));
    await first.close();

    const second = await FileRunStore.open(location);

    await second.append({
      type: EventType.RunFinished,
      status: RunStatus.Succeeded,
      totals: { usd: 2, ms: 30, nodes: 2 },
    });
    await second.save(checkpoint({ totals: { usd: 2, ms: 30, nodes: 2 } }));
    await second.close();

    const events = await readFile(
      path.join(FileRunStore.resolveRunDir(location), 'events.jsonl'),
      'utf8',
    );

    expect((await FileRunStore.read(location)).totals).toEqual({ usd: 2, ms: 30, nodes: 2 });
    expect(events.split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('refuses a run that was never checkpointed', async () => {
    await expect(FileRunStore.read(location)).rejects.toThrow(HistoryError);
  });

  it('refuses a checkpoint that is not valid JSON', async () => {
    const store = await FileRunStore.open(location);

    await store.close();
    await writeFile(path.join(FileRunStore.resolveRunDir(location), 'state.json'), '{ oops');

    await expect(FileRunStore.read(location)).rejects.toThrow(HistoryError);
  });

  it('refuses a checkpoint written by another layout version', async () => {
    const store = await FileRunStore.open(location);

    await store.close();
    await writeFile(
      path.join(FileRunStore.resolveRunDir(location), 'state.json'),
      JSON.stringify({ ...checkpoint(), version: SNAPSHOT_VERSION + 1 }),
    );

    await expect(FileRunStore.read(location)).rejects.toThrow();
  });
});
