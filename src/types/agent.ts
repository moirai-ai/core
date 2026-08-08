import { type Effort } from './common.js';

/** A single agent definition from `.moirai/agents.yaml`. */
export interface AgentDefinition {
  /** Referenced by agent and router nodes. */
  id: string;
  /** The runtime adapter. Only the Claude CLI adapter exists for now. */
  adapter: 'claude-cli';
  /** Per-agent override of the resolved binary path. */
  binPath: string | null;
  defaults: {
    model: string;
    effort: Effort;
  };
  /** Built-in tools this agent can expose to a node. */
  builtinTools: string[];
}

/** The parsed `.moirai/agents.yaml` file. */
export interface AgentsFile {
  version: 1;
  agents: AgentDefinition[];
}
