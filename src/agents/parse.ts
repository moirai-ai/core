import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { AgentsFileSchema, type AgentsFile } from './model.js';

/** Parse and validate `.moirai/agents.yaml` content. */
export function parseAgents(content: string, source = 'agents.yaml'): AgentsFile {
  return validate(AgentsFileSchema, parseYaml(content, source), source);
}
