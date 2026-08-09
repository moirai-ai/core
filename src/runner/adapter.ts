import { type Adapter } from '../agents/model.js';

/** How a resolved binary was located. */
export enum BinarySource {
  Override = 'override',
  Bundle = 'bundle',
  Path = 'path',
}

/** A resolved CLI executable and how it was found. */
export interface ResolvedBinary {
  path: string;
  source: BinarySource;
}

/** Injectable dependencies for binary resolution (primarily for testing). */
export interface ResolveBinaryOptions {
  /** Explicit binary path (from `config.claude.binPath`); takes precedence over autodetection. */
  binPathOverride?: string | null;
  homeDir?: string;
  pathEnv?: string;
  fileExists?: (path: string) => boolean;
  listDir?: (path: string) => string[];
}

/** The models, efforts, and permission modes an adapter's CLI supports. */
export interface AdapterCapabilities {
  readonly models: Readonly<Record<string, string>>;
  readonly efforts: Readonly<Record<string, string>>;
  readonly permissionModes: Readonly<Record<string, string>>;
}

/**
 * Drives one CLI tool. Claude is the first and only implementation for now; new CLIs are
 * added by implementing this contract and registering it. The engine routes a node to its
 * agent's adapter, which resolves the binary and (later) builds the invocation and parses
 * streamed output into events.
 */
export interface CliAdapter {
  readonly id: Adapter;
  readonly capabilities: AdapterCapabilities;
  resolveBinary(options?: ResolveBinaryOptions): ResolvedBinary;
}
