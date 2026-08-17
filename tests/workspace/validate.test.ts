import {
  Adapter,
  AGENT_DEFINITION_SCHEMA,
  type AgentDefinition,
  DEFAULT_AGENT_ID,
} from '../../src/agents/model.js';
import { CONFIG_SCHEMA } from '../../src/config/model.js';
import { EdgeKind, FLOW_SCHEMA, type Flow, FlowIssueCode } from '../../src/flows/model.js';
import { McpTransport, ToolKind, type ToolDefinition } from '../../src/tools/model.js';
import { findRegistryIssues, type WorkspaceRegistries } from '../../src/workspace/validate.js';

const agent: AgentDefinition = AGENT_DEFINITION_SCHEMA.parse({
  id: DEFAULT_AGENT_ID,
  adapter: Adapter.ClaudeCli,
  defaults: { model: 'sonnet', effort: 'medium' },
  builtinTools: ['Read'],
});

const sqlTool: ToolDefinition = {
  id: 'execute_sql',
  kind: ToolKind.Mcp,
  compatibleAgents: ['analyst'],
  server: { name: 'sql', transport: McpTransport.Stdio, command: 'node' },
};

function workspace(): WorkspaceRegistries {
  return {
    config: CONFIG_SCHEMA.parse({ version: 1 }),
    agents: new Map([[agent.id, agent]]),
    tools: new Map([[sqlTool.id, sqlTool]]),
  };
}

function agentNode(id: string, extra: Record<string, unknown> = {}): unknown {
  return {
    id,
    name: id,
    type: 'agent',
    agent: DEFAULT_AGENT_ID,
    prompt: 'go',
    outputSchema: {},
    ...extra,
  };
}

function flow(input: { entry?: string[]; nodes: unknown[]; edges?: unknown[] }): Flow {
  return FLOW_SCHEMA.parse({
    version: 1,
    id: 'f',
    name: 'F',
    entry: input.entry ?? ['a'],
    nodes: input.nodes,
    edges: input.edges ?? [],
  });
}

function codes(issues: { code: FlowIssueCode }[]): FlowIssueCode[] {
  return issues.map((issue) => issue.code);
}

describe('findRegistryIssues', () => {
  it('passes a flow whose every reference resolves', () => {
    const issues = findRegistryIssues(
      workspace(),
      flow({
        nodes: [agentNode('a', { tools: ['Read'] }), agentNode('b')],
        edges: [{ id: 'a-b', from: 'a', to: 'b', kind: EdgeKind.Always }],
      }),
    );

    expect(issues).toEqual([]);
  });

  it('reports every problem at once rather than the first', () => {
    const issues = findRegistryIssues(
      workspace(),
      flow({ nodes: [agentNode('a', { agent: 'ghost' }), agentNode('b', { agent: 'phantom' })] }),
    );

    expect(codes(issues)).toEqual([FlowIssueCode.UnknownAgent, FlowIssueCode.UnknownAgent]);
    expect(issues.map((issue) => issue.nodeId)).toEqual(['a', 'b']);
  });

  it('falls back to the workspace default agent for a node that names none', () => {
    const flowWithoutAgent = FLOW_SCHEMA.parse({
      version: 1,
      id: 'f',
      name: 'F',
      entry: ['a'],
      nodes: [{ id: 'a', name: 'a', type: 'agent', prompt: 'go', outputSchema: {} }],
      edges: [],
    });

    expect(findRegistryIssues(workspace(), flowWithoutAgent)).toEqual([]);
    expect(
      findRegistryIssues({ ...workspace(), agents: new Map() }, flowWithoutAgent).map(
        (issue) => issue.message,
      ),
    ).toEqual([`Node "a" references undefined agent "${DEFAULT_AGENT_ID}".`]);
  });

  it('reports a tool the agent cannot use', () => {
    const issues = findRegistryIssues(
      workspace(),
      flow({ nodes: [agentNode('a', { tools: ['execute_sql', 'Bash'] })] }),
    );

    expect(codes(issues)).toEqual([FlowIssueCode.IncompatibleTool, FlowIssueCode.UnknownTool]);
  });

  it('reports router candidates that are absent or unreachable', () => {
    const issues = findRegistryIssues(
      workspace(),
      flow({
        entry: ['r'],
        nodes: [
          {
            id: 'r',
            name: 'r',
            type: 'router',
            agent: DEFAULT_AGENT_ID,
            prompt: 'pick',
            candidates: ['a', 'ghost'],
            outputSchema: {},
          },
          agentNode('a'),
        ],
      }),
    );

    expect(codes(issues)).toEqual([
      FlowIssueCode.UnreachableCandidate,
      FlowIssueCode.UnknownCandidate,
    ]);
  });

  it('reports a template that reads state the flow cannot give it', () => {
    const issues = findRegistryIssues(
      {
        ...workspace(),
        config: CONFIG_SCHEMA.parse({ version: 1, vars: { branch: 'main' } }),
      },
      flow({
        nodes: [
          agentNode('a', { prompt: 'Build {{ outputs.plan.spec }} on {{ vars.branch }}' }),
          agentNode('b', { prompt: 'Ship {{ outputs.a.diff }} to {{ vars.target }}' }),
          agentNode('c', { prompt: 'Read {{ output.a }} and {{ answers.ghost }}' }),
        ],
      }),
    );

    expect(issues.map((issue) => [issue.nodeId, issue.code])).toEqual([
      ['a', FlowIssueCode.UnknownReferenceNode],
      ['b', FlowIssueCode.UnknownReferenceVariable],
      ['c', FlowIssueCode.UnknownReferenceSource],
      ['c', FlowIssueCode.UnknownReferenceNode],
    ]);
  });

  it('accepts a template that reads the run input and a node upstream of it', () => {
    const issues = findRegistryIssues(
      workspace(),
      flow({
        nodes: [
          agentNode('a'),
          agentNode('b', { prompt: 'Use {{ input.goal }} and {{ outputs.a }}' }),
        ],
      }),
    );

    expect(issues).toEqual([]);
  });

  it('reports a rejection edge that does not leave the node', () => {
    const issues = findRegistryIssues(
      workspace(),
      flow({
        nodes: [agentNode('a', { approval: { required: true, onReject: 'b-a' } }), agentNode('b')],
        edges: [{ id: 'b-a', from: 'b', to: 'a', kind: EdgeKind.Always }],
      }),
    );

    expect(codes(issues)).toEqual([FlowIssueCode.UnknownRejectEdge]);
  });

  it('accepts the default rejection that just stops the run', () => {
    const issues = findRegistryIssues(
      workspace(),
      flow({ nodes: [agentNode('a', { approval: { required: true } })] }),
    );

    expect(issues).toEqual([]);
  });
});
