import { type Effort, type PermissionMode } from './common.js';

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
}
