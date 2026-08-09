import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { TOOLS_FILE_SCHEMA, type ToolsFile } from './model.js';

/** Parse and validate `.moirai/tools.yaml` content. */
export function parseTools(content: string, source = 'tools.yaml'): ToolsFile {
  return validate(TOOLS_FILE_SCHEMA, parseYaml(content, source), source);
}
