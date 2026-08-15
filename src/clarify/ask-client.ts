import { connect } from 'node:net';

import { z } from 'zod';

import { JSON_VALUE_SCHEMA, type JsonValue } from '../runs/model.js';

/** The `ask_user` payload the `moirai-ask` bridge sends to core over the IPC socket. */
export interface AskRequest {
  nodeId: string;
  prompt: string;
  options?: string[];
  allowFreeform?: boolean;
}

const ANSWER_SCHEMA = z.object({ value: JSON_VALUE_SCHEMA });

/**
 * Send one `ask_user` request over the clarify socket and resolve with the user's answer. The
 * `moirai-ask` MCP bridge calls this from its tool handler: it connects, writes the request as a
 * JSON line, reads a single answer line, and returns the value to the agent as the tool result.
 */
export function askOverSocket(socketPath: string, request: AskRequest): Promise<JsonValue> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let buffer = '';

    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('error', reject);
    socket.on('data', (chunk: string) => {
      buffer += chunk;

      const newline = buffer.indexOf('\n');

      if (newline === -1) return;

      socket.end();
      resolveAnswer(buffer.slice(0, newline), resolve, reject);
    });
  });
}

function resolveAnswer(
  line: string,
  resolve: (value: JsonValue) => void,
  reject: (error: Error) => void,
): void {
  let json: unknown;

  try {
    json = JSON.parse(line);
  } catch (error) {
    reject(error instanceof Error ? error : new Error(String(error)));
    return;
  }

  const parsed = ANSWER_SCHEMA.safeParse(json);

  if (!parsed.success) {
    reject(new Error('Malformed answer from the clarify bridge.'));
    return;
  }

  resolve(parsed.data.value);
}
