/** Transport used by an MCP tool server. */
export type McpTransport = 'stdio' | 'http';

/** An MCP server definition backing a custom tool. */
export interface McpServerSpec {
  /** Server name; contributes the `mcp__<name>__<tool>` call name. */
  name: string;
  transport: McpTransport;
  /** Required for `stdio` transport. */
  command?: string;
  args?: string[];
  /** Required for `http` transport. */
  url?: string;
  env?: Record<string, string>;
}

/** A single tool definition from `.moirai/tools.yaml`. */
export interface ToolDefinition {
  /** Referenced by a node's `tools` field. */
  id: string;
  kind: 'mcp';
  /** Agents this tool may be attached to; validated on attachment. */
  compatibleAgents: string[];
  server: McpServerSpec;
}

/** The parsed `.moirai/tools.yaml` file. */
export interface ToolsFile {
  version: 1;
  tools: ToolDefinition[];
}
