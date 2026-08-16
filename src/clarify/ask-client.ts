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
 * The `moirai-ask` end of the clarify socket. The bridge calls {@link AskClient.ask} from its tool
 * handler: it connects, writes the request as a JSON line, reads a single answer line, and returns
 * the value to the agent as the tool result. One question is one connection, so several questions
 * from the same node are simply several calls.
 */
export class AskClient {
  /** The unix socket core listens on for this run; passed to the bridge as `MOIRAI_IPC`. */
  readonly socketPath: string;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  /** Send one question and resolve with the user's answer. */
  ask(request: AskRequest): Promise<JsonValue> {
    return new Promise((resolve, reject) => {
      const socket = connect(this.socketPath);
      let buffer = '';

      socket.setEncoding('utf8');
      socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
      socket.on('error', reject);
      socket.on('data', (chunk: string) => {
        buffer += chunk;

        const newline = buffer.indexOf('\n');

        if (newline === -1) return;

        socket.end();
        AskClient.#settle(buffer.slice(0, newline), resolve, reject);
      });
    });
  }

  /** Parse one answer line and settle the pending question with it. */
  static #settle(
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
}
