import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { FlowSchema, type Flow } from './model.js';

/** Parse and validate a `.moirai/flows/<flow>.yaml` file's content. */
export function parseFlow(content: string, source: string): Flow {
  return validate(FlowSchema, parseYaml(content, source), source);
}
