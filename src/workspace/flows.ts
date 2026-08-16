import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { type Flow } from '../flows/model.js';
import { parseFlow } from '../flows/parse.js';
import { isMissingFile, readText, readYaml } from './files.js';
import { flowIdOf, flowPathOf, flowsDirOf, moiraiDirOf } from './layout.js';
import { WorkspaceError } from './workspace-error.js';

/** Just enough of a flow file to list it, so a broken graph still shows up in a picker. */
const FLOW_HEADER_SCHEMA = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
});

/** A flow as a list shows it: what it is called and where it lives, without its graph. */
export interface FlowSummary {
  id: string;
  name: string;
  description?: string;
  path: string;
}

/**
 * Read one flow of a workspace. The file name carries the id, and the flow inside has to agree with
 * it — a mismatch would leave the run history filed under a name the picker never shows.
 */
export async function loadFlow(rootDir: string, flowId: string): Promise<Flow> {
  const filePath = flowPathOf(moiraiDirOf(rootDir), flowId);
  const content = await readText(filePath);

  if (content === null) throw new WorkspaceError(`Flow "${flowId}" was not found at ${filePath}.`);

  const flow = parseFlow(content, filePath);

  if (flow.id !== flowId) {
    throw new WorkspaceError(
      `${filePath}: flow declares id ${JSON.stringify(flow.id)} but its file is named "${flowId}".`,
    );
  }

  return flow;
}

/**
 * List the flows of a workspace, by name. Only the header of each file is read, so a flow whose
 * graph does not validate is still offered — opening it through {@link loadFlow} is what reports
 * the problem. Files that are not flows at all are left out, as is a workspace with no flows yet.
 */
export async function listFlows(rootDir: string): Promise<FlowSummary[]> {
  const dir = flowsDirOf(moiraiDirOf(rootDir));
  const summaries: FlowSummary[] = [];

  for (const fileName of await listDir(dir)) {
    const flowId = flowIdOf(fileName);

    if (flowId === null) continue;

    const filePath = path.join(dir, fileName);
    const header = await readHeader(filePath);

    if (header?.id !== flowId) continue;

    summaries.push({ ...header, path: filePath });
  }

  return summaries.toSorted((left, right) => left.name.localeCompare(right.name));
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (isMissingFile(error)) return [];

    throw error;
  }
}

/** The listable part of a flow file, or null when the file does not read as a flow. */
async function readHeader(filePath: string): Promise<z.infer<typeof FLOW_HEADER_SCHEMA> | null> {
  try {
    const parsed = FLOW_HEADER_SCHEMA.safeParse(await readYaml(filePath));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
