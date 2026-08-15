import { EventType, type MoiraiEvent } from '../../../src/runs/model.js';
import { type RunSummary } from '../../../src/runner/adapter.js';
import { mapClaudeStream } from '../../../src/runner/adapters/claude-events.js';

async function* toAsync(items: unknown[]): AsyncGenerator<unknown> {
  for (const item of items) yield item;
}

async function run(lines: unknown[]): Promise<{ events: MoiraiEvent[]; summary: RunSummary }> {
  const generator = mapClaudeStream('n1', toAsync(lines));
  const events: MoiraiEvent[] = [];

  let step = await generator.next();
  while (!step.done) {
    events.push(step.value);
    step = await generator.next();
  }

  return { events, summary: step.value };
}

describe('mapClaudeStream', () => {
  it('maps a full run into node events and a summary', async () => {
    const { events, summary } = await run([
      { type: 'system', subtype: 'init', session_id: 'sess-9', model: 'x' },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Reading files' },
            { type: 'tool_use', id: 'tu_1', name: 'Read', input: { path: 'a.ts' } },
          ],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'contents' }] },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } },
      {
        type: 'result',
        subtype: 'success',
        structured_output: { status: 'passed' },
        total_cost_usd: 0.01,
        usage: { input_tokens: 100, output_tokens: 50 },
        session_id: 'sess-9',
        is_error: false,
      },
    ]);

    expect(events).toEqual([
      { type: EventType.NodeSession, nodeId: 'n1', sessionId: 'sess-9' },
      { type: EventType.NodeThinking, nodeId: 'n1', text: 'hmm' },
      { type: EventType.NodeToken, nodeId: 'n1', text: 'Reading files' },
      { type: EventType.NodeToolUse, nodeId: 'n1', tool: 'Read', input: { path: 'a.ts' } },
      { type: EventType.NodeToolResult, nodeId: 'n1', tool: 'Read', output: 'contents' },
      { type: EventType.NodeToken, nodeId: 'n1', text: 'Done' },
      { type: EventType.NodeOutput, nodeId: 'n1', output: { status: 'passed' } },
      {
        type: EventType.NodeCost,
        nodeId: 'n1',
        usd: 0.01,
        usage: { inputTokens: 100, outputTokens: 50 },
      },
    ]);
    expect(summary).toEqual({
      isError: false,
      sessionId: 'sess-9',
      output: { status: 'passed' },
      usd: 0.01,
      usage: { inputTokens: 100, outputTokens: 50 },
    });
  });

  it('emits an error event and flags the summary on a non-success result', async () => {
    const { events, summary } = await run([{ type: 'result', subtype: 'error_max_turns' }]);

    expect(events).toEqual([
      { type: EventType.NodeOutput, nodeId: 'n1', output: null },
      {
        type: EventType.Error,
        nodeId: 'n1',
        message: 'claude finished with subtype "error_max_turns"',
      },
    ]);
    expect(summary.isError).toBe(true);
    expect(summary.output).toBeNull();
  });

  it('ignores unrecognized lines and content blocks', async () => {
    const { events } = await run([
      { type: 'system', subtype: 'api_retry', attempt: 2 },
      { type: 'stream_event', event: { type: 'message_start' } },
      { type: 'assistant', message: { content: [{ type: 'image', source: {} }] } },
    ]);

    expect(events).toEqual([]);
  });
});
