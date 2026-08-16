import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Workspace } from '../../src/workspace/workspace.js';

let rootDir: string;
let userDir: string;

describe('Workspace.init', () => {
  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'moirai-init-'));
    userDir = await mkdtemp(path.join(tmpdir(), 'moirai-home-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
    await rm(userDir, { recursive: true, force: true });
  });

  it('sets up a workspace that loads and lists nothing yet', async () => {
    const result = await Workspace.init(rootDir);

    expect(result.moiraiDir).toBe(path.join(rootDir, '.moirai'));
    expect(result.created).toEqual([
      path.join(rootDir, '.moirai', 'flows'),
      path.join(rootDir, '.moirai', 'config.yaml'),
      path.join(rootDir, '.moirai', '.gitignore'),
    ]);
    expect(result.skipped).toEqual([]);

    const workspace = await Workspace.load(rootDir, { moiraiHome: userDir, processEnv: {} });

    expect(workspace.config.defaults.agent).toBe('claude');
    expect(await workspace.listFlows()).toEqual([]);
  });

  it('keeps run history and local secrets out of version control', async () => {
    await Workspace.init(rootDir);

    const ignored = await readFile(path.join(rootDir, '.moirai', '.gitignore'), 'utf8');

    expect(ignored.split('\n').filter(Boolean)).toEqual(['.env', 'history/']);
  });

  it('leaves an existing setup alone and reports what it skipped', async () => {
    await Workspace.init(rootDir);
    await writeFile(
      path.join(rootDir, '.moirai', 'config.yaml'),
      'version: 1\nvars:\n  mine: kept\n',
    );

    const result = await Workspace.init(rootDir);

    expect(result.created).toEqual([]);
    expect(result.skipped).toHaveLength(3);

    const workspace = await Workspace.load(rootDir, { moiraiHome: userDir, processEnv: {} });

    expect(workspace.config.vars).toEqual({ mine: 'kept' });
  });

  it('fills in only what a partial setup is missing', async () => {
    await Workspace.init(rootDir);
    await rm(path.join(rootDir, '.moirai', '.gitignore'));

    const result = await Workspace.init(rootDir);

    expect(result.created).toEqual([path.join(rootDir, '.moirai', '.gitignore')]);
  });
});
