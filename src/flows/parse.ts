import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { FLOW_SCHEMA, type Flow } from './model.js';

/** Parse and validate a `.moirai/flows/<flow>.yaml` file's content. */
export function parseFlow(content: string, source: string): Flow {
  return validate(FLOW_SCHEMA, parseYaml(content, source), source);
}
