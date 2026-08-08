import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { ConfigSchema, type MoiraiConfig } from './model.js';

/** Parse and validate `.moirai/config.yaml` content. */
export function parseConfig(content: string, source = 'config.yaml'): MoiraiConfig {
  return validate(ConfigSchema, parseYaml(content, source), source);
}
