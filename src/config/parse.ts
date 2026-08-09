import { validate } from '../utils/validation.js';
import { parseYaml } from '../utils/yaml.js';
import { CONFIG_SCHEMA, type MoiraiConfig } from './model.js';

/** Parse and validate `.moirai/config.yaml` content. */
export function parseConfig(content: string, source = 'config.yaml'): MoiraiConfig {
  return validate(CONFIG_SCHEMA, parseYaml(content, source), source);
}
