import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { AGENTS_FILE_SCHEMA, type AgentsFile } from './model.js';

/** Parse and validate `.moirai/agents.yaml` content. */
export function parseAgents(content: string, source = 'agents.yaml'): AgentsFile {
  return validate(AGENTS_FILE_SCHEMA, parseYaml(content, source), source);
}
