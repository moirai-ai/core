import { EnvSource, type VarValue } from './model.js';
import { ConfigError } from './errors.js';

/** Inputs for building the environment lookup used to resolve `${env:NAME}`. */
export interface EnvResolutionOptions {
  /** Values parsed from a dotenv file (e.g. `.moirai/.env`). */
  dotenv?: Record<string, string>;
  /** The process environment; defaults to `process.env`. */
  processEnv?: Record<string, string | undefined>;
  /** Sources in priority order; the earliest that defines a name wins. */
  precedence?: EnvSource[];
}

const DEFAULT_PRECEDENCE: EnvSource[] = [EnvSource.Dotenv, EnvSource.Process];

const INTERPOLATION_PATTERN = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/gu;

/**
 * Parse dotenv-style content into a flat map. Supports `KEY=value`, `#` comment lines,
 * an optional `export ` prefix, and surrounding single or double quotes.
 */
export function parseDotenv(content: string): Record<string, string> {
  const result: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();

    if (line === '' || line.startsWith('#')) {
      continue;
    }

    const withoutExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const separator = withoutExport.indexOf('=');

    if (separator === -1) {
      continue;
    }

    const key = withoutExport.slice(0, separator).trim();

    if (key === '') {
      continue;
    }

    result[key] = stripQuotes(withoutExport.slice(separator + 1).trim());
  }

  return result;
}

/**
 * Merge the configured sources into a single lookup. The earliest source in
 * `precedence` that defines a name wins; sources omitted from the list are ignored.
 */
export function buildEnvLookup(options: EnvResolutionOptions = {}): Record<string, string> {
  const dotenv = options.dotenv ?? {};
  const processEnv = options.processEnv ?? {};
  const precedence = options.precedence ?? DEFAULT_PRECEDENCE;
  const lookup: Record<string, string> = {};

  for (const source of precedence) {
    const entries = source === EnvSource.Dotenv ? dotenv : processEnv;

    for (const [key, value] of Object.entries(entries)) {
      if (value !== undefined && !(key in lookup)) {
        lookup[key] = value;
      }
    }
  }

  return lookup;
}

/**
 * Replace every `${env:NAME}` / `${env:NAME:-default}` reference in a string. Names
 * missing from the lookup and lacking a default are collected into `missing`.
 */
export function interpolate(
  value: string,
  lookup: Record<string, string>,
  missing: Set<string>,
): string {
  return value.replace(INTERPOLATION_PATTERN, (_match, name: string, fallback?: string) => {
    if (name in lookup) {
      return lookup[name];
    }

    if (fallback !== undefined) {
      return fallback;
    }

    missing.add(name);
    return '';
  });
}

/**
 * Resolve declared `vars`, interpolating environment references in string values.
 * Throws a {@link ConfigError} listing every unresolved reference.
 */
export function resolveVars(
  vars: Record<string, VarValue>,
  lookup: Record<string, string>,
): Record<string, VarValue> {
  const missing = new Set<string>();
  const resolved: Record<string, VarValue> = {};

  for (const [key, value] of Object.entries(vars)) {
    resolved[key] = typeof value === 'string' ? interpolate(value, lookup, missing) : value;
  }

  if (missing.size > 0) {
    const names = [...missing].sort().join(', ');
    throw new ConfigError(
      `Unresolved environment variables: ${names}. Define them in the dotenv file or the process environment, or provide a \${env:NAME:-default}.`,
    );
  }

  return resolved;
}

function stripQuotes(value: string): string {
  if (value.length < 2) {
    return value;
  }

  const first = value[0];
  const last = value[value.length - 1];

  if ((first === '"' || first === "'") && first === last) {
    return value.slice(1, -1);
  }

  return value;
}
