import { Adapter, type AgentDefinition, Effort } from '../../src/agents/model.js';
import { ToolAttachmentError } from '../../src/tools/errors.js';
import { McpTransport, ToolKind, type ToolDefinition } from '../../src/tools/model.js';
import { resolveAttachedTools } from '../../src/tools/resolve.js';

const agent: AgentDefinition = {
  id: 'claude',
  adapter: Adapter.ClaudeCli,
  binPath: null,
  defaults: { model: 'sonnet', effort: Effort.Medium },
  builtinTools: ['Read', 'Bash'],
};

const sqlTool: ToolDefinition = {
  id: 'execute_sql',
  kind: ToolKind.Mcp,
  compatibleAgents: ['claude'],
  server: {
    name: 'sql',
    transport: McpTransport.Stdio,
    command: 'node',
    args: ['./mcp/sql.mjs'],
    env: { DB_URL: 'postgres://local' },
  },
};

const docsTool: ToolDefinition = {
  id: 'fetch_docs',
  kind: ToolKind.Mcp,
  compatibleAgents: ['claude'],
  server: { name: 'docs', transport: McpTransport.Http, url: 'https://example.com/mcp' },
};

const foreignTool: ToolDefinition = {
  id: 'restricted',
  kind: ToolKind.Mcp,
  compatibleAgents: ['someone-else'],
  server: { name: 'x', transport: McpTransport.Stdio, command: 'node' },
};

const registry = new Map<string, ToolDefinition>([
  [sqlTool.id, sqlTool],
  [docsTool.id, docsTool],
  [foreignTool.id, foreignTool],
]);

describe('resolveAttachedTools', () => {
  it('passes through built-in tools without an mcpConfig', () => {
    expect(resolveAttachedTools(['Read'], agent, registry)).toEqual({ allowedTools: ['Read'] });
  });

  it('returns an empty result for no attached tools', () => {
    expect(resolveAttachedTools([], agent, registry)).toEqual({ allowedTools: [] });
  });

  it('maps an stdio MCP tool to its call name and server entry', () => {
    expect(resolveAttachedTools(['execute_sql'], agent, registry)).toEqual({
      allowedTools: ['mcp__sql__execute_sql'],
      mcpConfig: {
        mcpServers: {
          sql: {
            type: McpTransport.Stdio,
            command: 'node',
            args: ['./mcp/sql.mjs'],
            env: { DB_URL: 'postgres://local' },
          },
        },
      },
    });
  });

  it('maps an http MCP tool to a url-only server entry', () => {
    expect(resolveAttachedTools(['fetch_docs'], agent, registry)).toEqual({
      allowedTools: ['mcp__docs__fetch_docs'],
      mcpConfig: {
        mcpServers: { docs: { type: McpTransport.Http, url: 'https://example.com/mcp' } },
      },
    });
  });

  it('combines built-in and MCP tools, preserving order', () => {
    const result = resolveAttachedTools(['Read', 'execute_sql', 'Bash'], agent, registry);

    expect(result.allowedTools).toEqual(['Read', 'mcp__sql__execute_sql', 'Bash']);
    expect(result.mcpConfig?.mcpServers.sql?.command).toBe('node');
  });

  it('throws for a tool that is incompatible with the agent', () => {
    expect(() => resolveAttachedTools(['restricted'], agent, registry)).toThrow(
      ToolAttachmentError,
    );
  });

  it('throws for a tool that is neither built-in nor registered', () => {
    expect(() => resolveAttachedTools(['nonexistent'], agent, registry)).toThrow(
      ToolAttachmentError,
    );
  });
});
