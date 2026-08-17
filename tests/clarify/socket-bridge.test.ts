import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SocketClarifyBridge } from '../../src/clarify/socket-bridge.js';
import { type PendingQuestion } from '../../src/scheduler/control.js';

function socketPath(): string {
  return path.join(tmpdir(), `moirai-ask-${randomUUID()}.sock`);
}

async function firstQuestion(bridge: SocketClarifyBridge): Promise<PendingQuestion> {
  for await (const pending of bridge.watchQuestions()) return pending;

  throw new Error('no question received');
}

async function connectClient(socket: string): Promise<ReturnType<typeof connect>> {
  const client = connect(socket);
  client.setEncoding('utf8');
  await new Promise<void>((resolve) => client.once('connect', resolve));

  return client;
}

describe('SocketClarifyBridge', () => {
  it('surfaces an ask and returns the answer to the client', async () => {
    const bridge = new SocketClarifyBridge(socketPath());
    await bridge.start();
    const client = await connectClient(bridge.socketPath);

    const answerLine = new Promise<string>((resolve) => {
      client.once('data', (chunk: string) => resolve(chunk));
    });

    client.write(
      `${JSON.stringify({ nodeId: 'a', prompt: 'Which?', options: ['x', 'y'], allowFreeform: true })}\n`,
    );

    const pending = await firstQuestion(bridge);
    expect(pending.question).toEqual({
      nodeId: 'a',
      prompt: 'Which?',
      options: ['x', 'y'],
      allowFreeform: true,
    });

    pending.respond({ chosen: 'y' });

    expect(JSON.parse((await answerLine).trim())).toEqual({ value: { chosen: 'y' } });

    client.end();
    await bridge.close();
  });

  it('defaults allowFreeform to false and ignores malformed lines', async () => {
    const bridge = new SocketClarifyBridge(socketPath());
    await bridge.start();
    const client = await connectClient(bridge.socketPath);

    client.write('not json at all\n');
    client.write(`${JSON.stringify({ nodeId: 'b', prompt: 'Go?' })}\n`);

    const pending = await firstQuestion(bridge);
    expect(pending.question).toEqual({ nodeId: 'b', prompt: 'Go?', allowFreeform: false });

    client.end();
    await bridge.close();
  });
});
