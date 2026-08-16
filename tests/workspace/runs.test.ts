import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Adapter, ADAPTER_CAPABILITIES } from '../../src/agents/model.js';
import { BinarySource, type CliAdapter, type RunSummary } from '../../src/runner/adapter.js';
import { EventType, type MoiraiEvent, NodeState, RunStatus } from '../../src/runs/model.js';
import { type Run } from '../../src/scheduler/run.js';
import { Workspace } from '../../src/workspace/workspace.js';
import { WorkspaceError } from '../../src/workspace/workspace-error.js';

let rootDir: string;
let userDir: string;

const FLOW_YAML = [
  'version: 1',
  'id: build',
  'name: Build',
  'entry: [a]',
  'nodes:',
  '  - id: a',
  '    name: A',
  '    type: agent',
  '    agent: claude',
  '    prompt: Work on {{ vars.branch }}',
  '    outputSchema: {}',
  '',
].join('\n');

function fakeAdapter(): CliAdapter {
  return {
    id: Adapter.ClaudeCli,
    capabilities: ADAPTER_CAPABILITIES[Adapter.ClaudeCli],
    resolveBinary: () => ({ path: 'claude', source: BinarySource.Path }),
    buildInvocation: () => ({ argv: [] }),
    // eslint-disable-next-line @typescript-eslint/require-await
    async *run(nodeId: string): AsyncGenerator<MoiraiEvent, RunSummary> {
      return { isError: false, usd: 0.25, output: { ran: nodeId } };
    },
  };
}

async function write(dir: string, fileName: string, content: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fileName), content);
}

async function loadWorkspace(): Promise<Workspace> {
  return Workspace.load(rootDir, { moiraiHome: userDir, processEnv: {} });
}

async function drain(run: Run): Promise<MoiraiEvent[]> {
  const events: MoiraiEvent[] = [];
  const collecting = (async () => {
    for await (const event of run.events()) {
      events.push(event);

      if (event.type === EventType.RunPaused) run.resume();
    }
  })();

  await run.start();
  await collecting;

  return events;
}

describe('Workspace#createRun', () => {
  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'moirai-runs-'));
    userDir = await mkdtemp(path.join(tmpdir(), 'moirai-home-'));
    await write(
      path.join(rootDir, '.moirai'),
      'config.yaml',
      'version: 1\nvars:\n  branch: main\n',
    );
    await write(path.join(rootDir, '.moirai', 'flows'), 'build.yaml', FLOW_YAML);
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
    await rm(userDir, { recursive: true, force: true });
  });

  it('runs a flow of the workspace and files its history under the run id', async () => {
    const workspace = await loadWorkspace();
    const flow = await workspace.loadFlow('build');
    const run = await workspace.createRun(flow, { runId: 'run-1', getAdapter: fakeAdapter });

    const result = await run.start();
    const runDir = path.join(rootDir, '.moirai', 'history', 'build', 'run-1');

    expect(result.status).toBe(RunStatus.Succeeded);
    expect(result.outputs.a).toEqual({ ran: 'a' });
    expect(result.totals.usd).toBe(0.25);
    expect(JSON.parse(await readFile(path.join(runDir, 'state.json'), 'utf8'))).toMatchObject({
      runId: 'run-1',
      flowId: 'build',
    });
    expect((await readFile(path.join(runDir, 'events.jsonl'), 'utf8')).trim()).not.toBe('');
  });

  it('gives each run an id of its own', async () => {
    const workspace = await loadWorkspace();
    const flow = await workspace.loadFlow('build');
    const first = await workspace.createRun(flow, { getAdapter: fakeAdapter });
    const second = await workspace.createRun(flow, { getAdapter: fakeAdapter });

    expect(first.id).not.toBe(second.id);
  });

  it('keeps no history when the workspace has resuming turned off', async () => {
    await write(
      path.join(rootDir, '.moirai'),
      'config.yaml',
      'version: 1\nresume:\n  enabled: false\n',
    );

    const workspace = await loadWorkspace();
    const run = await workspace.createRun(await workspace.loadFlow('build'), {
      runId: 'run-1',
      getAdapter: fakeAdapter,
    });

    await run.start();

    await expect(
      readFile(path.join(rootDir, '.moirai', 'history', 'build', 'run-1', 'state.json'), 'utf8'),
    ).rejects.toThrow();
  });
});

describe('Workspace.resumeRun', () => {
  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'moirai-runs-'));
    userDir = await mkdtemp(path.join(tmpdir(), 'moirai-home-'));
    await write(
      path.join(rootDir, '.moirai'),
      'config.yaml',
      'version: 1\nvars:\n  branch: main\n',
    );
    await write(path.join(rootDir, '.moirai', 'flows'), 'build.yaml', FLOW_YAML);
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
    await rm(userDir, { recursive: true, force: true });
  });

  it('picks a recorded run back up, held until it is resumed', async () => {
    const workspace = await loadWorkspace();
    const flow = await workspace.loadFlow('build');
    const first = await workspace.createRun(flow, { runId: 'run-1', getAdapter: fakeAdapter });

    await first.start();

    const resumed = await Workspace.resumeRun(rootDir, 'run-1', {
      moiraiHome: userDir,
      processEnv: {},
      getAdapter: fakeAdapter,
    });
    const events = await drain(resumed);

    expect(resumed.id).toBe('run-1');
    expect(events.filter((event) => event.type === EventType.RunPaused)).toEqual([
      { type: EventType.RunPaused, nodeId: undefined, reason: 'resumed from checkpoint' },
    ]);
    expect(
      events.some(
        (event) => event.type === EventType.NodeStateChanged && event.state === NodeState.Running,
      ),
    ).toBe(false);
  });

  it('refuses a run id nothing was recorded under', async () => {
    await (
      await loadWorkspace()
    ).createRun(await (await loadWorkspace()).loadFlow('build'), {
      runId: 'run-1',
      getAdapter: fakeAdapter,
    });

    await expect(
      Workspace.resumeRun(rootDir, 'ghost', { moiraiHome: userDir, processEnv: {} }),
    ).rejects.toThrow(WorkspaceError);
  });

  it('refuses to resume when the workspace keeps no history', async () => {
    await write(
      path.join(rootDir, '.moirai'),
      'config.yaml',
      'version: 1\nresume:\n  enabled: false\n',
    );

    await expect(
      Workspace.resumeRun(rootDir, 'run-1', { moiraiHome: userDir, processEnv: {} }),
    ).rejects.toThrow(WorkspaceError);
  });
});
