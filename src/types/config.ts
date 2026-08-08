import { type Effort, type PermissionMode } from './common.js';

/** A source of environment values used to resolve `${env:NAME}` references. */
export type EnvSource = 'dotenv' | 'process';

/** How environment values are sourced and prioritized. */
export interface EnvConfig {
  /** Path to the optional dotenv file. */
  dotenvPath: string;
  /** Sources in priority order; the earliest source that defines a name wins. */
  precedence: EnvSource[];
}

/** A user-declared global variable value, before and after interpolation. */
export type VarValue = string | number | boolean;

/** Global settings, read from `.moirai/config.yaml`. */
export interface MoiraiConfig {
  version: 1;
  claude: {
    /**
     * Explicit path to the `claude` binary. When null, the binary is resolved by
     * autodetecting the newest installed bundle, then falling back to `PATH`.
     */
    binPath: string | null;
    permissionMode: PermissionMode;
  };
  defaults: {
    agent: string;
    model: string;
    effort: Effort;
  };
  budgets: {
    perNodeUsd: number | null;
    perRunUsd: number | null;
    wallClockMs: number | null;
  };
  resume: {
    enabled: boolean;
  };
  /** Environment resolution settings. */
  env: EnvConfig;
  /**
   * Global variables usable in nodes as `{{ vars.NAME }}` and in edge conditions.
   * String values may interpolate `${env:NAME}` / `${env:NAME:-default}`.
   */
  vars: Record<string, VarValue>;
}
