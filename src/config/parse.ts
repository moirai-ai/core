import { AgentsFileSchema, type AgentsFile } from '../types/agent.js';
import { ConfigSchema, type MoiraiConfig } from '../types/config.js';
import { ToolsFileSchema, type ToolsFile } from '../types/tool.js';
import { validate } from '../validation.js';
import { parseYaml } from '../yaml.js';

/** Parse and validate `.moirai/config.yaml` content. */
export function parseConfig(content: string, source = 'config.yaml'): MoiraiConfig {
  return validate(ConfigSchema, parseYaml(content, source), source);
}

/** Parse and validate `.moirai/agents.yaml` content. */
export function parseAgents(content: string, source = 'agents.yaml'): AgentsFile {
  return validate(AgentsFileSchema, parseYaml(content, source), source);
}

/** Parse and validate `.moirai/tools.yaml` content. */
export function parseTools(content: string, source = 'tools.yaml'): ToolsFile {
  return validate(ToolsFileSchema, parseYaml(content, source), source);
}
