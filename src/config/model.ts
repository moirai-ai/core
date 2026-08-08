import { z } from 'zod';

import { EffortSchema, PermissionModeSchema } from '../agents/model.js';

/** A source of environment values used to resolve `${env:NAME}` references. */
export const EnvSourceSchema = z.enum(['dotenv', 'process']);
export type EnvSource = z.infer<typeof EnvSourceSchema>;

/** How environment values are sourced and prioritized. */
export const EnvConfigSchema = z
  .object({
    /** Path to the optional dotenv file. */
    dotenvPath: z.string().default('.moirai/.env'),
    /** Sources in priority order; the earliest source that defines a name wins. */
    precedence: z.array(EnvSourceSchema).default(['dotenv', 'process']),
  })
  .prefault({});
export type EnvConfig = z.infer<typeof EnvConfigSchema>;

/** A user-declared global variable value. */
export const VarValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type VarValue = z.infer<typeof VarValueSchema>;

/** Global settings, read from `.moirai/config.yaml`. */
export const ConfigSchema = z.object({
  version: z.literal(1),
  claude: z
    .object({
      /**
       * Explicit path to the `claude` binary. When null, the binary is resolved by
       * autodetecting the newest installed bundle, then falling back to `PATH`.
       */
      binPath: z.string().nullable().default(null),
      permissionMode: PermissionModeSchema.default('default'),
    })
    .prefault({}),
  defaults: z
    .object({
      agent: z.string().default('claude'),
      model: z.string().default('sonnet'),
      effort: EffortSchema.default('medium'),
    })
    .prefault({}),
  budgets: z
    .object({
      perNodeUsd: z.number().nullable().default(null),
      perRunUsd: z.number().nullable().default(null),
      wallClockMs: z.number().nullable().default(null),
    })
    .prefault({}),
  resume: z
    .object({
      enabled: z.boolean().default(true),
    })
    .prefault({}),
  /** Environment resolution settings. */
  env: EnvConfigSchema,
  /**
   * Global variables usable in nodes as `{{ vars.NAME }}` and in edge conditions.
   * String values may interpolate `${env:NAME}` / `${env:NAME:-default}`.
   */
  vars: z.record(z.string(), VarValueSchema).default({}),
});
export type MoiraiConfig = z.infer<typeof ConfigSchema>;
