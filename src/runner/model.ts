/** Injectable dependencies, primarily so resolution is testable without a real filesystem. */
export interface ResolveClaudeOptions {
  /** Explicit binary path (from `config.claude.binPath`); takes precedence over autodetection. */
  binPathOverride?: string | null;
  homeDir?: string;
  pathEnv?: string;
  fileExists?: (path: string) => boolean;
  listDir?: (path: string) => string[];
}

/** A resolved `claude` binary and how it was found. */
export interface ResolvedClaude {
  path: string;
  source: 'override' | 'bundle' | 'path';
}
