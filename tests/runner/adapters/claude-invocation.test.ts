import { Effort, PermissionMode } from '../../../src/agents/model.js';
import { SystemPromptMode } from '../../../src/flows/model.js';
import { SessionMode } from '../../../src/runner/adapter.js';
import { claudeAdapter } from '../../../src/runner/adapters/claude.js';

describe('buildClaudeInvocation', () => {
  it('builds a minimal invocation with the prompt on stdin', () => {
    const spec = claudeAdapter.buildInvocation({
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
    const spec = claudeAdapter.buildInvocation({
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
      session: { mode: SessionMode.Resume, id: 'sess-1', persist: true },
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

  it('turns session persistence off when the run cannot be resumed', () => {
    const spec = claudeAdapter.buildInvocation({
      prompt: 'p',
      permissionMode: PermissionMode.Default,
      session: { mode: SessionMode.Fresh, persist: false },
    });

    expect(spec.argv).toContain('--no-session-persistence');
    expect(spec.argv).not.toContain('--resume');
  });

  it('keeps sessions persisted when the run can be resumed', () => {
    const spec = claudeAdapter.buildInvocation({
      prompt: 'p',
      permissionMode: PermissionMode.Default,
      session: { mode: SessionMode.Fresh, persist: true },
    });

    expect(spec.argv).not.toContain('--no-session-persistence');
  });

  it('uses --system-prompt for replace mode', () => {
    const spec = claudeAdapter.buildInvocation({
      prompt: 'p',
      permissionMode: PermissionMode.Default,
      systemPrompt: { mode: SystemPromptMode.Replace, text: 'you are X' },
    });

    expect(spec.argv).toContain('--system-prompt');
    expect(spec.argv).not.toContain('--append-system-prompt');
  });

  it('appends an ultrathink trigger when thinking is on', () => {
    const spec = claudeAdapter.buildInvocation({
      prompt: 'solve',
      permissionMode: PermissionMode.Default,
      thinking: true,
    });

    expect(spec.stdin).toBe('solve\n\nultrathink');
  });
});
