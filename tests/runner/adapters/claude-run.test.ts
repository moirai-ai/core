import { PermissionMode } from '../../../src/agents/model.js';
import { type RunSummary } from '../../../src/runner/adapter.js';
import { claudeAdapter } from '../../../src/runner/adapters/claude.js';
import { type Spawner } from '../../../src/runner/process.js';
import { EventType, type MoiraiEvent } from '../../../src/runs/model.js';

function fakeSpawner(stdout: string): Spawner {
  return () => ({
    stdout: (async function* () {
      yield new TextEncoder().encode(stdout);
    })(),
    stderr: (async function* () {
      // no stderr
    })(),
    wait: () => Promise.resolve({ code: 0, signal: null }),
    kill: () => {},
  });
}

async function run(spawn: Spawner): Promise<{ events: MoiraiEvent[]; summary: RunSummary }> {
  const generator = claudeAdapter.run(
    'n1',
    { prompt: 'hi', permissionMode: PermissionMode.Default },
    { resolve: { binPathOverride: '/opt/claude', fileExists: () => true }, spawn },
  );

  const events: MoiraiEvent[] = [];
  let step = await generator.next();
  while (!step.done) {
    events.push(step.value);
    step = await generator.next();
  }

  return { events, summary: step.value };
}

describe('runClaude', () => {
  it('resolves, spawns, and streams a node run end to end', async () => {
    const lines = [
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Hello"}]}}',
      '{"type":"result","subtype":"success","result":"Hello","total_cost_usd":0.02,"usage":{"input_tokens":5,"output_tokens":3},"session_id":"s1","is_error":false}',
    ].join('\n');

    const { events, summary } = await run(fakeSpawner(`${lines}\n`));

    expect(events).toEqual([
      { type: EventType.NodeToken, nodeId: 'n1', text: 'Hello' },
      { type: EventType.NodeOutput, nodeId: 'n1', output: 'Hello' },
      {
        type: EventType.NodeCost,
        nodeId: 'n1',
        usd: 0.02,
        usage: { inputTokens: 5, outputTokens: 3 },
      },
    ]);
    expect(summary).toEqual({
      isError: false,
      output: 'Hello',
      usd: 0.02,
      usage: { inputTokens: 5, outputTokens: 3 },
      sessionId: 's1',
    });
  });
});
