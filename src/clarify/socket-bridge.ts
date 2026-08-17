import { unlink } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';

import { z } from 'zod';

import {
  type ClarifyBridge,
  type ClarifyQuestion,
  type PendingQuestion,
} from '../scheduler/control.js';
import { type JsonValue } from '../runs/model.js';
import { noop } from '../utils/noop.js';
import { type Wakeup } from '../utils/wakeup.js';

type AskMessage = z.infer<typeof ASK_MESSAGE_SCHEMA>;

/** One `ask_user` line from the `moirai-ask` bridge; tolerant of unknown fields. */
const ASK_MESSAGE_SCHEMA = z.object({
  nodeId: z.string(),
  prompt: z.string(),
  options: z.array(z.string()).optional(),
  allowFreeform: z.boolean().optional(),
});

/**
 * A {@link ClarifyBridge} backed by a unix-socket server. Each `moirai-ask` MCP process (one per
 * running node with `interaction.clarify`) connects and writes newline-delimited `ask` messages;
 * this server surfaces each as a {@link PendingQuestion} whose `respond` writes the answer back on
 * the same connection, which the bridge returns to the agent as the tool result.
 */
export class SocketClarifyBridge implements ClarifyBridge {
  readonly socketPath: string;

  readonly #server: Server;
  readonly #queue: PendingQuestion[] = [];
  #wakeups: Wakeup[] = [];
  #done = false;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
    this.#server = createServer((socket) => this.#onConnection(socket));
  }

  /** Start listening on the socket path. */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(this.socketPath, () => resolve());
    });
  }

  /** Stop the server, end the question stream, and remove the socket file. */
  async close(): Promise<void> {
    this.#done = true;
    this.#wake();

    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
    await unlink(this.socketPath).catch(noop);
  }

  async *watchQuestions(): AsyncGenerator<PendingQuestion> {
    let index = 0;

    while (true) {
      if (index < this.#queue.length) {
        yield this.#queue[index];
        index++;
        continue;
      }

      if (this.#done) return;

      await new Promise<void>((resolve) => this.#wakeups.push(resolve));
    }
  }

  #onConnection(socket: Socket): void {
    let buffer = '';
    socket.setEncoding('utf8');

    socket.on('data', (chunk: string) => {
      buffer += chunk;

      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        this.#enqueueAsk(buffer.slice(0, newline), socket);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    });
  }

  #enqueueAsk(line: string, socket: Socket): void {
    if (!line.trim()) return;

    const message = SocketClarifyBridge.#parseAsk(line);

    if (!message) return;

    const question: ClarifyQuestion = {
      nodeId: message.nodeId,
      prompt: message.prompt,
      options: message.options,
      allowFreeform: message.allowFreeform ?? false,
    };
    const respond = (value: JsonValue): void => {
      socket.write(`${JSON.stringify({ value })}\n`);
    };

    this.#queue.push({ question, respond });
    this.#wake();
  }

  #wake(): void {
    const wakeups = this.#wakeups;
    this.#wakeups = [];

    for (const resolve of wakeups) resolve();
  }

  static #parseAsk(line: string): AskMessage | null {
    let json: unknown;

    try {
      json = JSON.parse(line);
    } catch {
      return null;
    }

    const parsed = ASK_MESSAGE_SCHEMA.safeParse(json);

    return parsed.success ? parsed.data : null;
  }
}
