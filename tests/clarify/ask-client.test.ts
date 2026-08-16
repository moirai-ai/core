import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { askOverSocket } from '../../src/clarify/ask-client.js';
import { SocketClarifyBridge } from '../../src/clarify/socket-bridge.js';
import { type PendingQuestion } from '../../src/scheduler/control.js';

function socketPath(): string {
  return path.join(tmpdir(), `moirai-ask-${randomUUID()}.sock`);
}

async function firstQuestion(bridge: SocketClarifyBridge): Promise<PendingQuestion> {
  for await (const pending of bridge.watchQuestions()) return pending;

  throw new Error('no question received');
}

describe('askOverSocket', () => {
  it('round-trips a question through the bridge and resolves with the answer', async () => {
    const bridge = new SocketClarifyBridge(socketPath());
    await bridge.start();

    const answer = askOverSocket(bridge.socketPath, {
      nodeId: 'a',
      prompt: 'Which?',
      options: ['x', 'y'],
      allowFreeform: true,
    });

    const pending = await firstQuestion(bridge);
    expect(pending.question).toEqual({
      nodeId: 'a',
      prompt: 'Which?',
      options: ['x', 'y'],
      allowFreeform: true,
    });

    pending.respond({ picked: 'y' });

    expect(await answer).toEqual({ picked: 'y' });

    await bridge.close();
  });

  it('resolves with a scalar answer value', async () => {
    const bridge = new SocketClarifyBridge(socketPath());
    await bridge.start();

    const answer = askOverSocket(bridge.socketPath, { nodeId: 'b', prompt: 'Name?' });
    const pending = await firstQuestion(bridge);
    pending.respond('Ada');

    expect(await answer).toBe('Ada');

    await bridge.close();
  });
});
