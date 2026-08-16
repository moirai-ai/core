import { z } from 'zod';

export type McpServerSpec = z.infer<typeof MCP_SERVER_SPEC_SCHEMA>;

export type ToolDefinition = z.infer<typeof TOOL_DEFINITION_SCHEMA>;

export type ToolsFile = z.infer<typeof TOOLS_FILE_SCHEMA>;

/** Transport used by an MCP tool server. */
export enum McpTransport {
  Stdio = 'stdio',
  Http = 'http',
}
export const MCP_TRANSPORT_SCHEMA = z.enum(McpTransport);

/** The kind of a tool definition. */
export enum ToolKind {
  Mcp = 'mcp',
}
export const TOOL_KIND_SCHEMA = z.enum(ToolKind);

/** An MCP server definition backing a custom tool. */
export const MCP_SERVER_SPEC_SCHEMA = z
  .strictObject({
    /** Server name; contributes the `mcp__<name>__<tool>` call name. */
    name: z.string(),
    transport: MCP_TRANSPORT_SCHEMA,
    /** Required for `stdio` transport. */
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    /** Required for `http` transport. */
    url: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
  })
  .superRefine((server, ctx) => {
    if (server.transport === McpTransport.Stdio && server.command === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['command'],
        message: 'command is required for stdio transport',
      });
    }

    if (server.transport === McpTransport.Http && server.url === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'url is required for http transport',
      });
    }
  });

/** A single tool definition from `.moirai/tools.yaml`. */
export const TOOL_DEFINITION_SCHEMA = z.strictObject({
  /** Referenced by a node's `tools` field. */
  id: z.string(),
  kind: TOOL_KIND_SCHEMA,
  /** Agents this tool may be attached to; validated on attachment. */
  compatibleAgents: z.array(z.string()),
  server: MCP_SERVER_SPEC_SCHEMA,
});

/** The parsed `.moirai/tools.yaml` file. */
export const TOOLS_FILE_SCHEMA = z.strictObject({
  version: z.literal(1),
  tools: z.array(TOOL_DEFINITION_SCHEMA),
});
