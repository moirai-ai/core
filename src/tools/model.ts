import { z } from 'zod';

/** Transport used by an MCP tool server. */
export const McpTransportSchema = z.enum(['stdio', 'http']);
export type McpTransport = z.infer<typeof McpTransportSchema>;

/** An MCP server definition backing a custom tool. */
export const McpServerSpecSchema = z
  .object({
    /** Server name; contributes the `mcp__<name>__<tool>` call name. */
    name: z.string(),
    transport: McpTransportSchema,
    /** Required for `stdio` transport. */
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    /** Required for `http` transport. */
    url: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
  })
  .superRefine((server, ctx) => {
    if (server.transport === 'stdio' && server.command === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['command'],
        message: 'command is required for stdio transport',
      });
    }

    if (server.transport === 'http' && server.url === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'url is required for http transport',
      });
    }
  });
export type McpServerSpec = z.infer<typeof McpServerSpecSchema>;

/** A single tool definition from `.moirai/tools.yaml`. */
export const ToolDefinitionSchema = z.object({
  /** Referenced by a node's `tools` field. */
  id: z.string(),
  kind: z.literal('mcp'),
  /** Agents this tool may be attached to; validated on attachment. */
  compatibleAgents: z.array(z.string()),
  server: McpServerSpecSchema,
});
export type ToolDefinition = z.infer<typeof ToolDefinitionSchema>;

/** The parsed `.moirai/tools.yaml` file. */
export const ToolsFileSchema = z.object({
  version: z.literal(1),
  tools: z.array(ToolDefinitionSchema),
});
export type ToolsFile = z.infer<typeof ToolsFileSchema>;
