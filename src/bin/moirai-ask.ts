#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { askOverSocket } from '../clarify/ask-client.js';

/**
 * The `moirai-ask` MCP bridge. Core injects this stdio server into a clarifying node's
 * `--mcp-config` with `MOIRAI_IPC` (the run's clarify socket) and `MOIRAI_NODE` in its env. It
 * exposes one tool, `ask_user`; each call forwards the question to core over the socket and returns
 * the user's answer as the tool result, so the agent continues in the same session.
 */
async function main(): Promise<void> {
  const socketPath = process.env.MOIRAI_IPC;
  const nodeId = process.env.MOIRAI_NODE;

  if (socketPath === undefined || nodeId === undefined) {
    throw new Error('moirai-ask requires the MOIRAI_IPC and MOIRAI_NODE environment variables.');
  }

  const server = new McpServer({ name: 'moirai', version: '0.0.0' });

  server.registerTool(
    'ask_user',
    {
      description: 'Ask the human running this workflow a question and wait for their answer.',
      inputSchema: {
        prompt: z.string(),
        options: z.array(z.string()).optional(),
        allowFreeform: z.boolean().optional(),
      },
    },
    async ({ prompt, options, allowFreeform }) => {
      const value = await askOverSocket(socketPath, { nodeId, prompt, options, allowFreeform });
      const text = typeof value === 'string' ? value : JSON.stringify(value);

      return { content: [{ type: 'text', text }] };
    },
  );

  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  process.stderr.write(`moirai-ask: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
