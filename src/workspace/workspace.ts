import { randomUUID } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import {
  Adapter,
  AGENTS_FILE_SCHEMA,
  AGENT_DEFINITION_SCHEMA,
  type AgentDefinition,
  DEFAULT_AGENT_ID,
} from '../agents/model.js';
import {
  buildEnvLookup,
  type InterpolationContext,
  interpolate,
  parseDotenv,
  resolveVars,
} from '../config/env.js';
import { ConfigError } from '../config/errors.js';
import { CONFIG_SCHEMA, type MoiraiConfig } from '../config/model.js';
import { type Flow, type FlowIssue } from '../flows/model.js';
import { parseFlow } from '../flows/parse.js';
import { FileRunStore } from '../history/file-store.js';
import { type RunSnapshot } from '../history/model.js';
import { type RunStore } from '../history/store.js';
import { type JsonValue } from '../runs/model.js';
import { TOOLS_FILE_SCHEMA, type ToolDefinition } from '../tools/model.js';
import { type ExecutionContext } from '../scheduler/executor.js';
import { FlowGraph } from '../scheduler/graph.js';
import { Run } from '../scheduler/run.js';
import { validate } from '../utils/validation.js';
import { isExistingFile, isMissingFile, isPlainObject, readText, readYaml } from './files.js';
import {
  agentsPathOf,
  configPathOf,
  flowIdOf,
  flowPathOf,
  flowsDirOf,
  moiraiDirOf,
  toolsPathOf,
  type UserDirOptions,
  userMoiraiDir,
} from './layout.js';
import { registryIssuesOf } from './validate.js';
import { WorkspaceError } from './workspace-error.js';

const DOTENV_FILE = '.env';
const GITIGNORE_FILE = '.gitignore';

/** Run history and local secrets are per-machine; the rest of `.moirai/` is meant to be committed. */
const STARTER_GITIGNORE = `.env\nhistory/\n`;

/** Just enough of a flow file to list it, so a broken graph still shows up in a picker. */
const FLOW_HEADER_SCHEMA = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
});

/** Where to read a workspace from; the defaults read the real home and process environment. */
export interface LoadWorkspaceOptions extends UserDirOptions {
  processEnv?: Record<string, string | undefined>;
}

/** What setting a workspace up wrote, and what it found already in place. */
export interface InitResult {
  moiraiDir: string;
  created: string[];
  skipped: string[];
}

/**
 * Injectables a caller may substitute for a run: the process layer a node is driven through, the
 * signal that cancels it, and the clock its totals are measured with.
 */
export interface RunOverrides {
  getAdapter?: ExecutionContext['getAdapter'];
  spawn?: ExecutionContext['spawn'];
  signal?: AbortSignal;
  now?: () => number;
}

/** How a run is set up: what it is fed, and the id its history is filed under. */
export interface CreateRunOptions extends RunOverrides {
  input?: JsonValue;
  runId?: string;
}

/** How an interrupted run is picked back up: where to read it from, and what to drive it with. */
export interface ResumeRunOptions extends LoadWorkspaceOptions, RunOverrides {}

/** A flow as a list shows it: what it is called and where it lives, without its graph. */
export interface FlowSummary {
  id: string;
  name: string;
  description?: string;
  path: string;
}

/**
 * A repository set up for Moirai: where it is, how it is configured, and what its flows may draw
 * on. Settings arrive in layers — the schema's own defaults, then the user's `~/.moirai`, then the
 * repository's `.moirai` — each overriding the one before it key by key, so a machine-wide
 * `claude.binPath` survives a repository that only pins its own model. No layer has to exist: a
 * repository with no `.moirai` at all still loads, with the built-in defaults and the default
 * `claude` agent. Flows are deliberately not layered; they belong to the repository.
 */
export class Workspace {
  /** The root of the repository, not its `.moirai` directory. */
  readonly rootDir: string;
  readonly config: MoiraiConfig;

  // The registries a flow's nodes are resolved against.
  readonly agents: ReadonlyMap<string, AgentDefinition>;
  readonly tools: ReadonlyMap<string, ToolDefinition>;

  private constructor(
    rootDir: string,
    config: MoiraiConfig,
    agents: ReadonlyMap<string, AgentDefinition>,
    tools: ReadonlyMap<string, ToolDefinition>,
  ) {
    this.rootDir = rootDir;
    this.config = config;
    this.agents = agents;
    this.tools = tools;
  }

  /**
   * Set a repository up as a workspace: a `.moirai` directory with a starter config, a place for
   * flows, and a `.gitignore` for what must not be committed. Nothing is overwritten — an existing
   * file is reported as skipped — so this is safe to run on a workspace that is already set up, and
   * running it after a partial setup fills in only what is missing.
   */
  static async init(rootDir: string): Promise<InitResult> {
    const moiraiDir = moiraiDirOf(rootDir);
    const flowsDir = flowsDirOf(moiraiDir);
    const result: InitResult = { moiraiDir, created: [], skipped: [] };
    const files = [
      [configPathOf(moiraiDir), Workspace.#starterConfig()],
      [path.join(moiraiDir, GITIGNORE_FILE), STARTER_GITIGNORE],
    ] as const;

    if ((await mkdir(flowsDir, { recursive: true })) === undefined) {
      result.skipped.push(flowsDir);
    } else {
      result.created.push(flowsDir);
    }

    for (const [filePath, content] of files) {
      if (await Workspace.#writeNew(filePath, content)) {
        result.created.push(filePath);
      } else {
        result.skipped.push(filePath);
      }
    }

    return result;
  }

  /** Read the workspace rooted at `rootDir`, layering its settings as described above. */
  static async load(rootDir: string, options: LoadWorkspaceOptions = {}): Promise<Workspace> {
    const dirs = [userMoiraiDir(options), moiraiDirOf(rootDir)];
    const config = await Workspace.#readConfig(dirs);
    const envLookup = await Workspace.#readEnvLookup(rootDir, dirs, config, options.processEnv);

    return new Workspace(
      rootDir,
      { ...config, vars: resolveVars(config.vars, envLookup) },
      await Workspace.#readAgents(dirs, config),
      await Workspace.#readTools(dirs, envLookup),
    );
  }

  /**
   * Pick an interrupted run back up. The checkpoint says which flow it belongs to, so only the run
   * id is needed; the run comes back held, as {@link Run} does for any checkpoint, and one
   * `resume()` releases it. Fails when the workspace keeps no history, or has none for this run.
   */
  static async resumeRun(
    rootDir: string,
    runId: string,
    options: ResumeRunOptions = {},
  ): Promise<Run> {
    const workspace = await Workspace.load(rootDir, options);

    if (!workspace.config.resume.enabled) {
      throw new WorkspaceError(
        `Run "${runId}" cannot be resumed: this workspace has resume.enabled turned off.`,
      );
    }

    const flowId = await workspace.#findRunFlow(runId);
    const snapshot = await FileRunStore.read({ dir: workspace.#moiraiDir, flowId, runId });

    return workspace.#newRun(await workspace.loadFlow(flowId), runId, options, snapshot);
  }

  /**
   * Read one of the workspace's flows. The file name carries the id, and the flow inside has to
   * agree with it — a mismatch would file the run history under a name the picker never shows.
   */
  async loadFlow(flowId: string): Promise<Flow> {
    const filePath = flowPathOf(moiraiDirOf(this.rootDir), flowId);
    const content = await readText(filePath);

    if (content === null)
      throw new WorkspaceError(`Flow "${flowId}" was not found at ${filePath}.`);

    const flow = parseFlow(content, filePath);

    if (flow.id !== flowId) {
      throw new WorkspaceError(
        `${filePath}: flow declares id ${JSON.stringify(flow.id)} but its file is named "${flowId}".`,
      );
    }

    return flow;
  }

  /**
   * List the workspace's flows, by name. Only the header of each file is read, so a flow whose
   * graph does not validate is still offered — opening it through {@link loadFlow} is what reports
   * the problem. Files that are not flows are left out, as is a workspace with no flows yet.
   */
  async listFlows(): Promise<FlowSummary[]> {
    const dir = flowsDirOf(moiraiDirOf(this.rootDir));
    const summaries: FlowSummary[] = [];

    for (const fileName of await Workspace.#listDir(dir)) {
      const flowId = flowIdOf(fileName);

      if (flowId === null) continue;

      const filePath = path.join(dir, fileName);
      const header = await Workspace.#readFlowHeader(filePath);

      if (header?.id !== flowId) continue;

      summaries.push({ ...header, path: filePath });
    }

    return summaries.toSorted((left, right) => left.name.localeCompare(right.name));
  }

  /**
   * Set up a new run of one of the workspace's flows. Nothing is touched on disk until the run is
   * started; from then on its history is filed under the flow and the run id, unless the workspace
   * keeps no history at all.
   */
  createRun(flow: Flow, options: CreateRunOptions = {}): Run {
    return this.#newRun(flow, options.runId ?? randomUUID(), options, undefined, options.input);
  }

  /**
   * Everything wrong with a flow, reported rather than thrown: the graph's own problems first, then
   * what only this workspace's registries can answer.
   */
  validateFlow(flow: Flow): FlowIssue[] {
    return [...FlowGraph.issuesOf(flow), ...registryIssuesOf(this, flow)];
  }

  get #moiraiDir(): string {
    return moiraiDirOf(this.rootDir);
  }

  /** Assemble a run over this workspace, ready to open its history when it starts. */
  #newRun(
    flow: Flow,
    runId: string,
    overrides: RunOverrides,
    snapshot?: RunSnapshot,
    input?: JsonValue,
  ): Run {
    return new Run({
      flow,
      config: this.config,
      agents: this.agents,
      tools: this.tools,
      runId,
      input,
      snapshot,
      vars: this.config.vars,
      addDirs: [this.rootDir],
      openStore: this.#storeOpener(flow.id, runId),
      getAdapter: overrides.getAdapter,
      spawn: overrides.spawn,
      signal: overrides.signal,
      now: overrides.now,
    });
  }

  /**
   * How the run opens its history when it starts, or nothing when the workspace keeps none. Opening
   * is left to the run so that creating one holds no file open until it is actually started.
   */
  #storeOpener(flowId: string, runId: string): (() => Promise<RunStore>) | undefined {
    if (!this.config.resume.enabled) return undefined;

    const location = { dir: this.#moiraiDir, flowId, runId };

    return () => FileRunStore.open(location);
  }

  /** The flow a run belongs to, found by the history directory it was filed under. */
  async #findRunFlow(runId: string): Promise<string> {
    const historyDir = FileRunStore.historyDirOf(this.#moiraiDir);

    for (const flowId of await Workspace.#listDir(historyDir)) {
      if ((await Workspace.#listDir(path.join(historyDir, flowId))).includes(runId)) return flowId;
    }

    throw new WorkspaceError(`No run "${runId}" is recorded under ${historyDir}.`);
  }

  /** Merge every layer's `config.yaml` before validating, so an absent key defers to the one below. */
  static async #readConfig(dirs: readonly string[]): Promise<MoiraiConfig> {
    let merged: Record<string, unknown> = { version: 1 };
    let source = 'config.yaml';

    for (const dir of dirs) {
      const filePath = configPathOf(dir);
      const raw = await readYaml(filePath);

      if (raw === null) continue;

      if (!isPlainObject(raw)) throw new ConfigError(`${filePath}: expected a mapping.`);

      merged = Workspace.#mergeInto({ ...merged }, raw);
      source = filePath;
    }

    return validate(CONFIG_SCHEMA, merged, source);
  }

  /** Build the `${env:NAME}` lookup from both dotenv files and the process environment. */
  static async #readEnvLookup(
    rootDir: string,
    dirs: readonly string[],
    config: MoiraiConfig,
    processEnv?: Record<string, string | undefined>,
  ): Promise<Record<string, string>> {
    const dotenv: Record<string, string> = {};

    for (const dir of dirs) {
      Object.assign(dotenv, parseDotenv((await readText(path.join(dir, DOTENV_FILE))) ?? ''));
    }

    const configured = await readText(path.resolve(rootDir, config.env.dotenvPath));

    if (configured !== null) Object.assign(dotenv, parseDotenv(configured));

    return buildEnvLookup({
      dotenv,
      processEnv: processEnv ?? process.env,
      precedence: config.env.precedence,
    });
  }

  /** Collect the agent registry, later layers overriding earlier ones by id. */
  static async #readAgents(
    dirs: readonly string[],
    config: MoiraiConfig,
  ): Promise<Map<string, AgentDefinition>> {
    const agents = new Map<string, AgentDefinition>();

    for (const dir of dirs) {
      const filePath = agentsPathOf(dir);
      const raw = await readYaml(filePath);

      if (raw === null) continue;

      for (const agent of validate(AGENTS_FILE_SCHEMA, raw, filePath).agents) {
        agents.set(agent.id, agent);
      }
    }

    if (!agents.has(DEFAULT_AGENT_ID)) {
      agents.set(DEFAULT_AGENT_ID, Workspace.#defaultAgent(config));
    }

    return agents;
  }

  /** The agent a workspace falls back on: the Claude CLI, set up from the configured defaults. */
  static #defaultAgent(config: MoiraiConfig): AgentDefinition {
    return AGENT_DEFINITION_SCHEMA.parse({
      id: DEFAULT_AGENT_ID,
      adapter: Adapter.ClaudeCli,
      defaults: { model: config.defaults.model, effort: config.defaults.effort },
    });
  }

  /** Collect the tool registry, resolving each server's environment references as it goes. */
  static async #readTools(
    dirs: readonly string[],
    envLookup: Record<string, string>,
  ): Promise<Map<string, ToolDefinition>> {
    const tools = new Map<string, ToolDefinition>();

    for (const dir of dirs) {
      const filePath = toolsPathOf(dir);
      const raw = await readYaml(filePath);

      if (raw === null) continue;

      for (const tool of validate(TOOLS_FILE_SCHEMA, raw, filePath).tools) {
        tools.set(tool.id, Workspace.#resolveToolEnv(tool, envLookup, filePath));
      }
    }

    return tools;
  }

  /** Resolve `${env:NAME}` in a tool server's environment, where secrets are threaded through. */
  static #resolveToolEnv(
    tool: ToolDefinition,
    envLookup: Record<string, string>,
    source: string,
  ): ToolDefinition {
    const env = tool.server.env;

    if (env === undefined) return tool;

    const context: InterpolationContext = { envLookup, missingNames: new Set() };
    const resolved: Record<string, string> = {};

    for (const [key, value] of Object.entries(env)) resolved[key] = interpolate(value, context);

    if (context.missingNames.size > 0) {
      const names = [...context.missingNames].toSorted().join(', ');

      throw new ConfigError(
        `${source}: tool "${tool.id}" references unresolved environment variables: ${names}.`,
      );
    }

    return { ...tool, server: { ...tool.server, env: resolved } };
  }

  /** Overlay `source` onto `target`, descending into mappings and replacing everything else. */
  static #mergeInto(
    target: Record<string, unknown>,
    source: Record<string, unknown>,
  ): Record<string, unknown> {
    for (const [key, value] of Object.entries(source)) {
      const existing = target[key];

      target[key] =
        isPlainObject(existing) && isPlainObject(value)
          ? Workspace.#mergeInto({ ...existing }, value)
          : value;
    }

    return target;
  }

  /** Write a file only if it is not there yet; returns whether it was written. */
  static async #writeNew(filePath: string, content: string): Promise<boolean> {
    try {
      await writeFile(filePath, content, { flag: 'wx' });

      return true;
    } catch (error) {
      if (isExistingFile(error)) return false;

      throw error;
    }
  }

  /** A config that states the defaults the engine already applies, and comments the rest. */
  static #starterConfig(): string {
    const defaults = CONFIG_SCHEMA.parse({ version: 1 }).defaults;

    return [
      '# Moirai workspace settings.',
      '# Machine-wide defaults live in ~/.moirai/config.yaml; what is set here overrides them,',
      '# key by key, for this repository only.',
      'version: 1',
      '',
      'defaults:',
      `  agent: ${defaults.agent}`,
      `  model: ${defaults.model}`,
      `  effort: ${defaults.effort}`,
      '',
      '# claude:',
      '#   binPath: null # explicit path to the claude binary; autodetected when unset',
      '#   permissionMode: default',
      '',
      '# budgets:',
      '#   perNodeUsd: null',
      '#   perRunUsd: null',
      '',
      '# vars: # usable in prompts as {{ vars.NAME }} and in edge conditions as vars.NAME',
      '#   targetBranch: main',
      '#   dbUrl: ${env:DATABASE_URL} # read from .moirai/.env or the environment',
      '',
    ].join('\n');
  }

  static async #listDir(dir: string): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch (error) {
      if (isMissingFile(error)) return [];

      throw error;
    }
  }

  /** The listable part of a flow file, or null when the file does not read as a flow. */
  static async #readFlowHeader(
    filePath: string,
  ): Promise<z.infer<typeof FLOW_HEADER_SCHEMA> | null> {
    try {
      const parsed = FLOW_HEADER_SCHEMA.safeParse(await readYaml(filePath));

      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
}
