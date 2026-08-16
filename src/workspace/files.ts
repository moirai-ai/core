import { readFile } from 'node:fs/promises';

import { parseYaml } from '../utils/yaml.js';

/** Read a file, or null when there is none; anything else about it is an error worth raising. */
export async function readText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return null;

    throw error;
  }
}

/** Read and parse a YAML file, or null when there is none. */
export async function readYaml(filePath: string): Promise<unknown> {
  const content = await readText(filePath);

  return content === null ? null : parseYaml(content, filePath);
}

/** Structural rather than `instanceof`: a filesystem error may come from another realm. */
export function isMissingFile(error: unknown): boolean {
  return isPlainObject(error) && String(error.code) === 'ENOENT';
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
