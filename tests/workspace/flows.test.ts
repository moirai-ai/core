import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ValidationError } from '../../src/utils/errors.js';
import { Workspace } from '../../src/workspace/workspace.js';
import { WorkspaceError } from '../../src/workspace/workspace-error.js';

let rootDir: string;
let workspace: Workspace;

function flowYaml(id: string, extra = ''): string {
  return `version: 1\nid: ${id}\nname: Flow ${id}\nentry: [a]\nnodes:\n  - id: a\n    name: A\n    type: agent\n    agent: claude\n    prompt: go\n    outputSchema: {}\n${extra}`;
}

async function writeFlow(fileName: string, content: string): Promise<void> {
  const dir = path.join(rootDir, '.moirai', 'flows');

  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fileName), content);
}

describe('Workspace#loadFlow', () => {
  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'moirai-flows-'));
    workspace = await Workspace.load(rootDir, { moiraiHome: rootDir, processEnv: {} });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('reads a flow by its id', async () => {
    await writeFlow('build.yaml', flowYaml('build'));

    const flow = await workspace.loadFlow('build');

    expect(flow.id).toBe('build');
    expect(flow.nodes).toHaveLength(1);
  });

  it('says where it looked when the flow is not there', async () => {
    await expect(workspace.loadFlow('missing')).rejects.toThrow(
      new RegExp(path.join('.moirai', 'flows', 'missing.yaml').replaceAll('\\', '\\\\'), 'u'),
    );
  });

  it('refuses a flow whose declared id disagrees with its file name', async () => {
    await writeFlow('build.yaml', flowYaml('other'));

    await expect(workspace.loadFlow('build')).rejects.toThrow(WorkspaceError);
  });

  it('reports a flow that does not match the schema', async () => {
    await writeFlow('build.yaml', 'version: 1\nid: build\nname: Flow\nentry: [a]\nnodes: nope\n');

    await expect(workspace.loadFlow('build')).rejects.toThrow(ValidationError);
  });
});

describe('Workspace#listFlows', () => {
  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'moirai-flows-'));
    workspace = await Workspace.load(rootDir, { moiraiHome: rootDir, processEnv: {} });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('lists the flows of a workspace by name', async () => {
    await writeFlow('zeta.yaml', flowYaml('zeta'));
    await writeFlow('alpha.yaml', `${flowYaml('alpha')}description: The first one\n`);

    const flows = await workspace.listFlows();

    expect(flows.map((flow) => flow.id)).toEqual(['alpha', 'zeta']);
    expect(flows[0]?.description).toBe('The first one');
    expect(flows[0]?.path).toBe(path.join(rootDir, '.moirai', 'flows', 'alpha.yaml'));
  });

  it('still lists a flow whose graph does not validate', async () => {
    await writeFlow('broken.yaml', 'version: 1\nid: broken\nname: Broken\nnodes: nope\n');

    expect((await workspace.listFlows()).map((flow) => flow.id)).toEqual(['broken']);
    await expect(workspace.loadFlow('broken')).rejects.toThrow(ValidationError);
  });

  it('leaves out files that are not flows', async () => {
    await writeFlow('notes.md', '# not a flow');
    await writeFlow('garbage.yaml', ':\n  - [');
    await writeFlow('mismatched.yaml', flowYaml('other'));
    await writeFlow('good.yaml', flowYaml('good'));

    expect((await workspace.listFlows()).map((flow) => flow.id)).toEqual(['good']);
  });

  it('lists nothing for a workspace with no flows directory', async () => {
    expect(await workspace.listFlows()).toEqual([]);
  });
});
