import { Effort, PermissionMode } from '../../../src/agents/model.js';
import { SessionMode, SystemPromptMode } from '../../../src/flows/model.js';
import { buildClaudeInvocation } from '../../../src/runner/adapters/claude.js';

describe('buildClaudeInvocation', () => {
  it('builds a minimal invocation with the prompt on stdin', () => {
    const spec = buildClaudeInvocation({
      prompt: 'do the thing',
      permissionMode: PermissionMode.Default,
    });

    expect(spec.stdin).toBe('do the thing');
    expect(spec.argv).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'default',
    ]);
  });

  it('maps model, effort, tools, mcp, schema, guards, add-dirs, and resume', () => {
    const spec = buildClaudeInvocation({
      prompt: 'p',
      permissionMode: PermissionMode.AcceptEdits,
      model: 'opus',
      effort: Effort.High,
      systemPrompt: { mode: SystemPromptMode.Append, text: 'be careful' },
      allowedTools: ['Read', 'mcp__sql__execute_sql'],
      mcpConfig: { mcpServers: { sql: { command: 'node' } } },
      outputSchema: { type: 'object' },
      guards: { maxBudgetUsd: 1.5, maxTurns: 10 },
      addDirs: ['/repo'],
      session: { mode: SessionMode.Resume, id: 'sess-1' },
    });

    expect(spec.argv).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--model',
      'opus',
      '--effort',
      'high',
      '--append-system-prompt',
      'be careful',
      '--allowedTools',
      'Read,mcp__sql__execute_sql',
      '--mcp-config',
      '{"mcpServers":{"sql":{"command":"node"}}}',
      '--strict-mcp-config',
      '--json-schema',
      '{"type":"object"}',
      '--max-budget-usd',
      '1.5',
      '--max-turns',
      '10',
      '--add-dir',
      '/repo',
      '--resume',
      'sess-1',
    ]);
  });

  it('uses --system-prompt for replace mode', () => {
    const spec = buildClaudeInvocation({
      prompt: 'p',
      permissionMode: PermissionMode.Default,
      systemPrompt: { mode: SystemPromptMode.Replace, text: 'you are X' },
    });

    expect(spec.argv).toContain('--system-prompt');
    expect(spec.argv).not.toContain('--append-system-prompt');
  });

  it('appends an ultrathink trigger when thinking is on', () => {
    const spec = buildClaudeInvocation({
      prompt: 'solve',
      permissionMode: PermissionMode.Default,
      thinking: true,
    });

    expect(spec.stdin).toBe('solve\n\nultrathink');
  });
});
