import {
  Adapter,
  AGENT_DEFINITION_SCHEMA,
  type AgentDefinition,
  Effort,
  PermissionMode,
} from '../../src/agents/model.js';
import { CONFIG_SCHEMA } from '../../src/config/model.js';
import {
  AGENT_NODE_SCHEMA,
  type AgentNode,
  ROUTER_NODE_SCHEMA,
  type RouterNode,
} from '../../src/flows/model.js';
import { SessionMode } from '../../src/runner/adapter.js';
import { McpTransport, ToolKind, type ToolDefinition } from '../../src/tools/model.js';
import {
  buildInvocationRequest,
  buildRouterInvocationRequest,
  type InvocationBuildContext,
  InvocationError,
} from '../../src/scheduler/caller.js';

const agent: AgentDefinition = AGENT_DEFINITION_SCHEMA.parse({
  id: 'claude',
  adapter: Adapter.ClaudeCli,
  defaults: { model: 'sonnet', effort: Effort.Medium },
  builtinTools: ['Read', 'Bash'],
});

const sqlTool: ToolDefinition = {
  id: 'execute_sql',
  kind: ToolKind.Mcp,
  compatibleAgents: ['claude'],
  server: { name: 'sql', transport: McpTransport.Stdio, command: 'node', args: ['./sql.mjs'] },
};

function context(overrides: Partial<InvocationBuildContext> = {}): InvocationBuildContext {
  return {
    agents: new Map([['claude', agent]]),
    tools: new Map([[sqlTool.id, sqlTool]]),
    config: CONFIG_SCHEMA.parse({ version: 1 }),
    template: {
      outputs: { plan: { spec: 'do the thing' } },
      vars: { branch: 'main' },
      answers: {},
    },
    ...overrides,
  };
}

function agentNode(input: Record<string, unknown>): AgentNode {
  return AGENT_NODE_SCHEMA.parse({
    name: 'Node',
    type: 'agent',
    agent: 'claude',
    outputSchema: { type: 'object' },
    ...input,
  });
}

describe('buildInvocationRequest', () => {
  it('templates the prompt and falls back to the agent defaults', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Build {{ outputs.plan.spec }} on {{ vars.branch }}' }),
      context(),
    );

    expect(request.prompt).toBe('Build do the thing on main');
    expect(request.model).toBe('sonnet');
    expect(request.effort).toBe(Effort.Medium);
    expect(request.permissionMode).toBe(PermissionMode.Default);
    expect(request.outputSchema).toEqual({ type: 'object' });
    expect(request.allowedTools).toBeUndefined();
    expect(request.mcpConfig).toBeUndefined();
    expect(request.session).toEqual({ mode: SessionMode.Fresh, persist: true });
    expect(request.guards).toBeUndefined();
  });

  it('applies node overrides, tools, and CLI-enforced guards', () => {
    const request = buildInvocationRequest(
      agentNode({
        id: 'review',
        prompt: 'Review it',
        model: 'opus',
        effort: Effort.High,
        thinking: true,
        systemPrompt: { mode: 'append', text: 'Be strict.' },
        tools: ['Read', 'execute_sql'],
        keepContext: true,
        guards: { maxTurns: 20, maxBudgetUsd: 1.5, timeoutMs: 1000 },
      }),
      context(),
    );

    expect(request.model).toBe('opus');
    expect(request.effort).toBe(Effort.High);
    expect(request.thinking).toBe(true);
    expect(request.systemPrompt).toEqual({ mode: 'append', text: 'Be strict.' });
    expect(request.allowedTools).toEqual(['Read', 'mcp__sql__execute_sql']);
    expect(request.mcpConfig).toEqual({
      mcpServers: { sql: { type: McpTransport.Stdio, command: 'node', args: ['./sql.mjs'] } },
    });
    expect(request.session).toEqual({ mode: SessionMode.Fresh, persist: true });
    expect(request.guards).toEqual({ maxTurns: 20, maxBudgetUsd: 1.5 });
  });

  it('runs a node that names no agent on the workspace default', () => {
    const request = buildInvocationRequest(
      AGENT_NODE_SCHEMA.parse({
        id: 'impl',
        name: 'Node',
        type: 'agent',
        prompt: 'Go',
        outputSchema: { type: 'object' },
      }),
      context(),
    );

    expect(request.model).toBe('sonnet');
    expect(request.effort).toBe(Effort.Medium);
  });

  it('falls back to the workspace defaults for an agent that states none', () => {
    const bare = AGENT_DEFINITION_SCHEMA.parse({ id: 'bare', adapter: Adapter.ClaudeCli });
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go', agent: 'bare' }),
      context({
        agents: new Map([[bare.id, bare]]),
        config: CONFIG_SCHEMA.parse({ version: 1, defaults: { model: 'opus', effort: 'high' } }),
      }),
    );

    expect(request.model).toBe('opus');
    expect(request.effort).toBe(Effort.High);
  });

  it('continues the session the run hands it', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go' }),
      context({ sessionId: 'sess-1' }),
    );

    expect(request.session).toEqual({ mode: SessionMode.Resume, id: 'sess-1', persist: true });
  });

  it('turns session persistence off when the workspace cannot resume runs', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go' }),
      context({ config: CONFIG_SCHEMA.parse({ version: 1, resume: { enabled: false } }) }),
    );

    expect(request.session).toEqual({ mode: SessionMode.Fresh, persist: false });
  });

  it('omits guards that only carry non-CLI limits', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go', guards: { timeoutMs: 500, maxIterations: 3 } }),
      context(),
    );

    expect(request.guards).toBeUndefined();
  });

  it('passes workspace directories through as addDirs', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go' }),
      context({ addDirs: ['/work'] }),
    );

    expect(request.addDirs).toEqual(['/work']);
  });

  it('throws when the node references an undefined agent', () => {
    expect(() =>
      buildInvocationRequest(agentNode({ id: 'impl', prompt: 'Go', agent: 'ghost' }), context()),
    ).toThrow(InvocationError);
  });

  it('injects the ask_user bridge when the node clarifies and a launch is configured', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go', interaction: { clarify: true } }),
      context({ clarify: { socketPath: '/tmp/moirai.sock', command: 'node', args: ['ask.js'] } }),
    );

    expect(request.allowedTools).toEqual(['mcp__moirai__ask_user']);
    expect(request.mcpConfig).toEqual({
      mcpServers: {
        moirai: {
          type: McpTransport.Stdio,
          command: 'node',
          args: ['ask.js'],
          env: { MOIRAI_IPC: '/tmp/moirai.sock', MOIRAI_NODE: 'impl' },
        },
      },
    });
  });

  it('merges the clarify bridge alongside an attached MCP tool', () => {
    const request = buildInvocationRequest(
      agentNode({
        id: 'impl',
        prompt: 'Go',
        tools: ['execute_sql'],
        interaction: { clarify: true },
      }),
      context({ clarify: { socketPath: '/tmp/moirai.sock', command: 'node', args: ['ask.js'] } }),
    );

    expect(request.allowedTools).toEqual(['mcp__sql__execute_sql', 'mcp__moirai__ask_user']);
    expect(request.mcpConfig).toEqual({
      mcpServers: {
        sql: { type: McpTransport.Stdio, command: 'node', args: ['./sql.mjs'] },
        moirai: {
          type: McpTransport.Stdio,
          command: 'node',
          args: ['ask.js'],
          env: { MOIRAI_IPC: '/tmp/moirai.sock', MOIRAI_NODE: 'impl' },
        },
      },
    });
  });

  it('does not inject the bridge when no clarify launch is configured', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go', interaction: { clarify: true } }),
      context(),
    );

    expect(request.allowedTools).toBeUndefined();
    expect(request.mcpConfig).toBeUndefined();
  });

  it('does not inject the bridge when the node does not clarify', () => {
    const request = buildInvocationRequest(
      agentNode({ id: 'impl', prompt: 'Go' }),
      context({ clarify: { socketPath: '/tmp/moirai.sock', command: 'node', args: ['ask.js'] } }),
    );

    expect(request.mcpConfig).toBeUndefined();
  });
});

function routerNode(input: Record<string, unknown>): RouterNode {
  return ROUTER_NODE_SCHEMA.parse({
    name: 'Router',
    type: 'router',
    agent: 'claude',
    candidates: ['research', 'done'],
    outputSchema: { type: 'object' },
    ...input,
  });
}

describe('buildRouterInvocationRequest', () => {
  it('templates the prompt and takes model and effort from the agent defaults', () => {
    const request = buildRouterInvocationRequest(
      routerNode({ id: 'route', prompt: 'Pick after {{ outputs.plan.spec }}' }),
      context(),
    );

    expect(request.prompt).toBe('Pick after do the thing');
    expect(request.model).toBe('sonnet');
    expect(request.effort).toBe(Effort.Medium);
    expect(request.permissionMode).toBe(PermissionMode.Default);
    expect(request.outputSchema).toEqual({ type: 'object' });
    expect(request.allowedTools).toBeUndefined();
    expect(request.session).toEqual({ mode: SessionMode.Fresh, persist: true });
    expect(request.systemPrompt).toBeUndefined();
  });

  it('carries CLI-enforced guards and workspace directories', () => {
    const request = buildRouterInvocationRequest(
      routerNode({ id: 'route', prompt: 'Pick', guards: { maxTurns: 5, timeoutMs: 1000 } }),
      context({ addDirs: ['/work'] }),
    );

    expect(request.guards).toEqual({ maxTurns: 5 });
    expect(request.addDirs).toEqual(['/work']);
  });

  it('throws when the node references an undefined agent', () => {
    expect(() =>
      buildRouterInvocationRequest(
        routerNode({ id: 'route', prompt: 'Pick', agent: 'ghost' }),
        context(),
      ),
    ).toThrow(InvocationError);
  });
});
