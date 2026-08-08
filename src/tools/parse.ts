import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { ToolsFileSchema, type ToolsFile } from './model.js';

/** Parse and validate `.moirai/tools.yaml` content. */
export function parseTools(content: string, source = 'tools.yaml'): ToolsFile {
  return validate(ToolsFileSchema, parseYaml(content, source), source);
}
