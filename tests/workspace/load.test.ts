import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Adapter, DEFAULT_AGENT_ID } from '../../src/agents/model.js';
import { ConfigError } from '../../src/config/errors.js';
import { EnvSource } from '../../src/config/model.js';
import { ValidationError } from '../../src/utils/errors.js';
import { Workspace } from '../../src/workspace/workspace.js';

let rootDir: string;
let userDir: string;

async function write(dir: string, fileName: string, content: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fileName), content);
}

function repoMoiraiDir(): string {
  return path.join(rootDir, '.moirai');
}

function load(processEnv: Record<string, string | undefined> = {}): Promise<Workspace> {
  return Workspace.load(rootDir, { moiraiHome: userDir, processEnv });
}

describe('Workspace.load', () => {
  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'moirai-root-'));
    userDir = await mkdtemp(path.join(tmpdir(), 'moirai-home-'));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
    await rm(userDir, { recursive: true, force: true });
  });

  it('loads a repository that has no moirai directory at all', async () => {
    const workspace = await load();

    expect(workspace.rootDir).toBe(rootDir);
    expect(workspace.config.defaults.agent).toBe(DEFAULT_AGENT_ID);
    expect(workspace.tools.size).toBe(0);
    expect(workspace.agents.get(DEFAULT_AGENT_ID)).toEqual(
      expect.objectContaining({ id: DEFAULT_AGENT_ID, adapter: Adapter.ClaudeCli }),
    );
  });

  it('layers the repository config over the user config', async () => {
    await write(
      userDir,
      'config.yaml',
      'version: 1\nclaude:\n  binPath: /opt/claude\ndefaults:\n  model: opus\n  effort: high\n',
    );
    await write(repoMoiraiDir(), 'config.yaml', 'version: 1\ndefaults:\n  model: sonnet\n');

    const workspace = await load();

    expect(workspace.config.claude.binPath).toBe('/opt/claude');
    expect(workspace.config.defaults.model).toBe('sonnet');
    expect(workspace.config.defaults.effort).toBe('high');
  });

  it('merges vars by key and resolves environment references', async () => {
    await write(userDir, 'config.yaml', 'version: 1\nvars:\n  shared: from-user\n  branch: main\n');
    await write(
      repoMoiraiDir(),
      'config.yaml',
      'version: 1\nvars:\n  branch: release\n  token: ${env:TOKEN}\n  fallback: ${env:ABSENT:-none}\n',
    );

    const workspace = await load({ TOKEN: 'from-process' });

    expect(workspace.config.vars).toEqual({
      shared: 'from-user',
      branch: 'release',
      token: 'from-process',
      fallback: 'none',
    });
  });

  it('lets the dotenv file win over the process environment by default', async () => {
    await write(repoMoiraiDir(), 'config.yaml', 'version: 1\nvars:\n  token: ${env:TOKEN}\n');
    await write(repoMoiraiDir(), '.env', 'TOKEN=from-dotenv\n');

    const workspace = await load({ TOKEN: 'from-process' });

    expect(workspace.config.vars.token).toBe('from-dotenv');
  });

  it('honours a configured precedence that puts the process environment first', async () => {
    await write(
      repoMoiraiDir(),
      'config.yaml',
      `version: 1\nenv:\n  precedence: [${EnvSource.Process}, ${EnvSource.Dotenv}]\nvars:\n  token: \${env:TOKEN}\n`,
    );
    await write(repoMoiraiDir(), '.env', 'TOKEN=from-dotenv\n');

    const workspace = await load({ TOKEN: 'from-process' });

    expect(workspace.config.vars.token).toBe('from-process');
  });

  it('fails on an environment reference nothing defines', async () => {
    await write(repoMoiraiDir(), 'config.yaml', 'version: 1\nvars:\n  token: ${env:MISSING}\n');

    await expect(load()).rejects.toThrow(ConfigError);
  });

  it('overrides user agents by id and keeps the rest', async () => {
    await write(
      userDir,
      'agents.yaml',
      `version: 1\nagents:\n  - id: ${DEFAULT_AGENT_ID}\n    adapter: ${Adapter.ClaudeCli}\n    binPath: /opt/claude\n    defaults: { model: opus, effort: high }\n  - id: reviewer\n    adapter: ${Adapter.ClaudeCli}\n    defaults: { model: sonnet, effort: low }\n`,
    );
    await write(
      repoMoiraiDir(),
      'agents.yaml',
      `version: 1\nagents:\n  - id: ${DEFAULT_AGENT_ID}\n    adapter: ${Adapter.ClaudeCli}\n    defaults: { model: sonnet, effort: medium }\n`,
    );

    const workspace = await load();

    expect(workspace.agents.get(DEFAULT_AGENT_ID)?.binPath).toBeNull();
    expect(workspace.agents.get(DEFAULT_AGENT_ID)?.defaults.model).toBe('sonnet');
    expect(workspace.agents.get('reviewer')?.defaults.model).toBe('sonnet');
  });

  it('keeps the default agent available alongside a registry that omits it', async () => {
    await write(
      repoMoiraiDir(),
      'agents.yaml',
      `version: 1\nagents:\n  - id: reviewer\n    adapter: ${Adapter.ClaudeCli}\n    defaults: { model: opus, effort: high }\n`,
    );

    const workspace = await load();

    expect(workspace.agents.get(DEFAULT_AGENT_ID)).toBeDefined();
    expect(workspace.agents.get('reviewer')).toBeDefined();
  });

  it('resolves environment references in a tool server environment', async () => {
    await write(repoMoiraiDir(), 'config.yaml', 'version: 1\n');
    await write(repoMoiraiDir(), '.env', 'DB_URL=postgres://local\n');
    await write(
      repoMoiraiDir(),
      'tools.yaml',
      'version: 1\ntools:\n  - id: execute_sql\n    kind: mcp\n    compatibleAgents: [claude]\n    server:\n      name: sql\n      transport: stdio\n      command: node\n      env:\n        DB_URL: ${env:DB_URL}\n',
    );

    const workspace = await load();

    expect(workspace.tools.get('execute_sql')?.server.env).toEqual({
      DB_URL: 'postgres://local',
    });
  });

  it('fails on a tool whose environment reference nothing defines', async () => {
    await write(
      repoMoiraiDir(),
      'tools.yaml',
      'version: 1\ntools:\n  - id: execute_sql\n    kind: mcp\n    compatibleAgents: [claude]\n    server:\n      name: sql\n      transport: stdio\n      command: node\n      env:\n        DB_URL: ${env:NOWHERE}\n',
    );

    await expect(load()).rejects.toThrow(ConfigError);
  });

  it('reports a config that does not match the schema', async () => {
    await write(
      repoMoiraiDir(),
      'config.yaml',
      'version: 1\nclaude:\n  permissionMode: nonsense\n',
    );

    await expect(load()).rejects.toThrow(ValidationError);
  });
});
