import { type MoiraiConfig } from '../config/model.js';

/** A node that may name the agent it runs on, or leave it to the workspace. */
interface AgentUser {
  agent?: string;
}

/**
 * The id of the agent a node runs on: the one it names, or the workspace's `defaults.agent` when
 * it names none — which is what lets a flow of a single-agent workspace leave the field out.
 */
export function resolveAgentId(node: AgentUser, config: MoiraiConfig): string {
  return node.agent ?? config.defaults.agent;
}
