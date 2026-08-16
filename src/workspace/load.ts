import { readFile } from 'node:fs/promises';
import path from 'node:path';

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
import { TOOLS_FILE_SCHEMA, type ToolDefinition } from '../tools/model.js';
import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import {
  agentsPathOf,
  configPathOf,
  moiraiDirOf,
  toolsPathOf,
  type UserDirOptions,
  userMoiraiDir,
} from './layout.js';

const DOTENV_FILE = '.env';

/** A workspace as core sees it: where it lives, how it is configured, and what a run may draw on. */
export interface Workspace {
  rootDir: string;
  config: MoiraiConfig;
  agents: ReadonlyMap<string, AgentDefinition>;
  tools: ReadonlyMap<string, ToolDefinition>;
}

/** Where to read a workspace from; the defaults read the real home and process environment. */
export interface LoadWorkspaceOptions extends UserDirOptions {
  processEnv?: Record<string, string | undefined>;
}

/**
 * Read the workspace rooted at `rootDir`. Settings come in layers — the schema's own defaults, then
 * the user's `~/.moirai`, then the repository's `.moirai` — each overriding the one before it, so a
 * machine-wide `claude.binPath` survives a repository that only sets its own model. No layer has to
 * exist: a repository with no `.moirai` at all still loads, with the built-in defaults and the
 * default `claude` agent. Flows are deliberately not layered; they belong to the repository.
 */
export async function loadWorkspace(
  rootDir: string,
  options: LoadWorkspaceOptions = {},
): Promise<Workspace> {
  const dirs = [userMoiraiDir(options), moiraiDirOf(rootDir)];
  const config = await loadConfig(dirs);
  const envLookup = await loadEnvLookup(rootDir, dirs, config, options.processEnv);

  return {
    rootDir,
    config: { ...config, vars: resolveVars(config.vars, envLookup) },
    agents: await loadAgents(dirs, config),
    tools: await loadTools(dirs, envLookup),
  };
}

/** Merge every layer's `config.yaml` before validating, so an absent key defers to the layer below. */
async function loadConfig(dirs: readonly string[]): Promise<MoiraiConfig> {
  let merged: Record<string, unknown> = { version: 1 };
  let source = 'config.yaml';

  for (const dir of dirs) {
    const filePath = configPathOf(dir);
    const raw = await readYaml(filePath);

    if (raw === null) continue;

    if (!isPlainObject(raw)) throw new ConfigError(`${filePath}: expected a mapping.`);

    merged = mergeInto({ ...merged }, raw);
    source = filePath;
  }

  return validate(CONFIG_SCHEMA, merged, source);
}

/** Build the `${env:NAME}` lookup from both dotenv files and the process environment. */
async function loadEnvLookup(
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
async function loadAgents(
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

  if (!agents.has(DEFAULT_AGENT_ID)) agents.set(DEFAULT_AGENT_ID, defaultAgent(config));

  return agents;
}

/** The agent a workspace falls back on: the Claude CLI, set up from the configured defaults. */
function defaultAgent(config: MoiraiConfig): AgentDefinition {
  return AGENT_DEFINITION_SCHEMA.parse({
    id: DEFAULT_AGENT_ID,
    adapter: Adapter.ClaudeCli,
    defaults: { model: config.defaults.model, effort: config.defaults.effort },
  });
}

/** Collect the tool registry, resolving each server's environment references as it goes. */
async function loadTools(
  dirs: readonly string[],
  envLookup: Record<string, string>,
): Promise<Map<string, ToolDefinition>> {
  const tools = new Map<string, ToolDefinition>();

  for (const dir of dirs) {
    const filePath = toolsPathOf(dir);
    const raw = await readYaml(filePath);

    if (raw === null) continue;

    for (const tool of validate(TOOLS_FILE_SCHEMA, raw, filePath).tools) {
      tools.set(tool.id, resolveToolEnv(tool, envLookup, filePath));
    }
  }

  return tools;
}

/** Resolve `${env:NAME}` in a tool server's environment, where secrets are threaded through. */
function resolveToolEnv(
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

/** Read a YAML file, or null when there is none; anything else about it is an error worth raising. */
async function readYaml(filePath: string): Promise<unknown> {
  const content = await readText(filePath);

  return content === null ? null : parseYaml(content, filePath);
}

async function readText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return null;

    throw error;
  }
}

/** Structural rather than `instanceof`: a filesystem error may come from another realm. */
function isMissingFile(error: unknown): boolean {
  return isPlainObject(error) && String(error.code) === 'ENOENT';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Overlay `source` onto `target`, descending into mappings and replacing everything else. */
function mergeInto(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  for (const [key, value] of Object.entries(source)) {
    const existing = target[key];

    target[key] =
      isPlainObject(existing) && isPlainObject(value) ? mergeInto({ ...existing }, value) : value;
  }

  return target;
}
