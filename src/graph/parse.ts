import { FlowSchema, type Flow } from '../types/flow.js';
import { validate } from '../validation.js';
import { parseYaml } from '../yaml.js';

/** Parse and validate a `.moirai/flows/<flow>.yaml` file's content. */
export function parseFlow(content: string, source: string): Flow {
  return validate(FlowSchema, parseYaml(content, source), source);
}
