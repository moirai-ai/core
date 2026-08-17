import { z } from 'zod';

import {
  ClaudeModel,
  DEFAULT_AGENT_ID,
  Effort,
  EFFORT_SCHEMA,
  PermissionMode,
  PERMISSION_MODE_SCHEMA,
} from '../agents/model.js';

export type EnvConfig = z.infer<typeof ENV_CONFIG_SCHEMA>;

export type VarValue = z.infer<typeof VAR_VALUE_SCHEMA>;

export type MoiraiConfig = z.infer<typeof CONFIG_SCHEMA>;

/** A source of environment values used to resolve `${env:NAME}` references. */
export enum EnvSource {
  Dotenv = 'dotenv',
  Process = 'process',
}
export const ENV_SOURCE_SCHEMA = z.enum(EnvSource);

/** How environment values are sourced and prioritized. */
export const ENV_CONFIG_SCHEMA = z
  .strictObject({
    /** Path to the optional dotenv file. */
    dotenvPath: z.string().default('.moirai/.env'),
    /** Sources in priority order; the earliest source that defines a name wins. */
    precedence: z.array(ENV_SOURCE_SCHEMA).default([EnvSource.Dotenv, EnvSource.Process]),
  })
  .prefault({});

/** A user-declared global variable value. */
export const VAR_VALUE_SCHEMA = z.union([z.string(), z.number(), z.boolean()]);

/** Global settings, read from `.moirai/config.yaml`. */
export const CONFIG_SCHEMA = z.strictObject({
  version: z.literal(1),
  claude: z
    .strictObject({
      /**
       * Explicit path to the `claude` binary. When null, the binary is resolved by
       * autodetecting the newest installed bundle, then falling back to `PATH`.
       */
      binPath: z.string().nullable().default(null),
      permissionMode: PERMISSION_MODE_SCHEMA.default(PermissionMode.Default),
    })
    .prefault({}),
  defaults: z
    .strictObject({
      agent: z.string().default(DEFAULT_AGENT_ID),
      model: z.string().default(ClaudeModel.Sonnet),
      effort: EFFORT_SCHEMA.default(Effort.Medium),
    })
    .prefault({}),
  budgets: z
    .strictObject({
      perNodeUsd: z.number().nullable().default(null),
      perRunUsd: z.number().nullable().default(null),
      wallClockMs: z.number().nullable().default(null),
    })
    .prefault({}),
  resume: z
    .strictObject({
      enabled: z.boolean().default(true),
    })
    .prefault({}),
  /** Environment resolution settings. */
  env: ENV_CONFIG_SCHEMA,
  /**
   * Global variables usable in nodes as `{{ vars.NAME }}` and in edge conditions.
   * String values may interpolate `${env:NAME}` / `${env:NAME:-default}`.
   */
  vars: z.record(z.string(), VAR_VALUE_SCHEMA).default({}),
});
