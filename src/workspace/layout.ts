import { homedir } from 'node:os';
import path from 'node:path';

import { WorkspaceError } from './workspace-error.js';

/** Where to look for the user-level directory; the defaults read the real environment. */
export interface UserDirOptions {
  /** Overrides the user-level directory outright; defaults to `MOIRAI_HOME`. */
  moiraiHome?: string;
  /** The user's home directory; defaults to the running user's. */
  homeDir?: string;
}

/** The directory Moirai keeps its files in, both in a repository and in the user's home. */
export const MOIRAI_DIR = '.moirai';

/** The environment variable that relocates the user-level directory. */
export const MOIRAI_HOME_ENV = 'MOIRAI_HOME';

const CONFIG_FILE = 'config.yaml';
const AGENTS_FILE = 'agents.yaml';
const TOOLS_FILE = 'tools.yaml';
const FLOWS_DIR = 'flows';
const FLOW_EXTENSION = '.yaml';

/** Flow ids name a file, so they are kept to characters that cannot walk out of the flows dir. */
const FLOW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** The `.moirai` directory of a workspace, given the root of the repository it belongs to. */
export function resolveMoiraiDir(rootDir: string): string {
  return path.join(rootDir, MOIRAI_DIR);
}

/**
 * The user-level `.moirai` directory, holding the settings that belong to a machine rather than
 * to a repository — where `claude` lives, which model to reach for by default, shared registries.
 */
export function resolveUserMoiraiDir(options: UserDirOptions = {}): string {
  const override = options.moiraiHome ?? process.env[MOIRAI_HOME_ENV];

  if (override !== undefined && override !== '') return path.resolve(override);

  return path.join(options.homeDir ?? homedir(), MOIRAI_DIR);
}

export function resolveConfigPath(moiraiDir: string): string {
  return path.join(moiraiDir, CONFIG_FILE);
}

export function resolveAgentsPath(moiraiDir: string): string {
  return path.join(moiraiDir, AGENTS_FILE);
}

export function resolveToolsPath(moiraiDir: string): string {
  return path.join(moiraiDir, TOOLS_FILE);
}

export function resolveFlowsDir(moiraiDir: string): string {
  return path.join(moiraiDir, FLOWS_DIR);
}

/** The file a flow is read from. Throws when the id could name anything but a file in `flows/`. */
export function resolveFlowPath(moiraiDir: string, flowId: string): string {
  if (!FLOW_ID_PATTERN.test(flowId)) {
    throw new WorkspaceError(
      `Flow id ${JSON.stringify(flowId)} is not usable as a file name: use letters, digits, dots, dashes, and underscores.`,
    );
  }

  return path.join(resolveFlowsDir(moiraiDir), `${flowId}${FLOW_EXTENSION}`);
}

/** The flow id a file in `flows/` carries, or null when the file is not a flow. */
export function parseFlowId(fileName: string): string | null {
  if (!fileName.endsWith(FLOW_EXTENSION)) return null;

  const flowId = fileName.slice(0, -FLOW_EXTENSION.length);

  return FLOW_ID_PATTERN.test(flowId) ? flowId : null;
}
