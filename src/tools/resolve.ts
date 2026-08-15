import { type AgentDefinition } from '../agents/model.js';
import { ToolAttachmentError } from './errors.js';
import { McpTransport, type McpServerSpec, type ToolDefinition } from './model.js';

/** A single MCP server entry in an assembled `--mcp-config`, keyed by server name. */
export interface McpServerConfig {
  type: McpTransport;
  command?: string;
  args?: readonly string[];
  env?: Record<string, string>;
  url?: string;
}

/** The `--mcp-config` document assembled from a node's attached MCP tools. */
export interface McpConfig {
  mcpServers: Record<string, McpServerConfig>;
}

/** Tools resolved for one node: allowed tool names plus the MCP servers to launch, if any. */
export interface AttachedTools {
  allowedTools: string[];
  mcpConfig?: McpConfig;
}

/**
 * Resolve a node's attached tool ids against its agent and the tool registry. Each id is either
 * a built-in tool the agent exposes (passed through as an allowed tool name) or a custom MCP tool
 * (contributing `mcp__<server>__<tool>` to `allowedTools` and its server to the assembled
 * `mcpConfig`). Throws a {@link ToolAttachmentError} for an unknown or incompatible tool.
 */
export function resolveAttachedTools(
  toolIds: readonly string[],
  agent: AgentDefinition,
  registry: ReadonlyMap<string, ToolDefinition>,
): AttachedTools {
  const allowedTools: string[] = [];
  const mcpServers: Record<string, McpServerConfig> = {};

  for (const toolId of toolIds) {
    const tool = registry.get(toolId);

    if (tool !== undefined) {
      if (!tool.compatibleAgents.includes(agent.id)) {
        throw new ToolAttachmentError(
          `Tool "${toolId}" is not compatible with agent "${agent.id}".`,
        );
      }

      allowedTools.push(`mcp__${tool.server.name}__${tool.id}`);
      mcpServers[tool.server.name] = toServerConfig(tool.server);
      continue;
    }

    if (agent.builtinTools.includes(toolId)) {
      allowedTools.push(toolId);
      continue;
    }

    throw new ToolAttachmentError(
      `Tool "${toolId}" is neither a built-in tool of agent "${agent.id}" nor a registered tool.`,
    );
  }

  if (Object.keys(mcpServers).length === 0) return { allowedTools };

  return { allowedTools, mcpConfig: { mcpServers } };
}

function toServerConfig(server: McpServerSpec): McpServerConfig {
  if (server.transport === McpTransport.Http) return { type: McpTransport.Http, url: server.url };

  const config: McpServerConfig = { type: McpTransport.Stdio, command: server.command };

  if (server.args !== undefined) config.args = server.args;

  if (server.env !== undefined) config.env = server.env;

  return config;
}
