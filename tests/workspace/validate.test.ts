import {
  Adapter,
  AGENT_DEFINITION_SCHEMA,
  type AgentDefinition,
  DEFAULT_AGENT_ID,
} from '../../src/agents/model.js';
import { CONFIG_SCHEMA } from '../../src/config/model.js';
import { EdgeKind, FLOW_SCHEMA, type Flow } from '../../src/flows/model.js';
import { McpTransport, ToolKind, type ToolDefinition } from '../../src/tools/model.js';
import { type Workspace } from '../../src/workspace/load.js';
import { FlowIssueCode, validateFlow } from '../../src/workspace/validate.js';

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

function workspace(): Workspace {
  return {
    rootDir: '/repo',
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

describe('validateFlow', () => {
  it('passes a flow whose every reference resolves', () => {
    const issues = validateFlow(
      workspace(),
      flow({
        nodes: [agentNode('a', { tools: ['Read'] }), agentNode('b')],
        edges: [{ id: 'a-b', from: 'a', to: 'b', kind: EdgeKind.Always }],
      }),
    );

    expect(issues).toEqual([]);
  });

  it('reports a flow with no entry and an entry that is not a node', () => {
    expect(codes(validateFlow(workspace(), flow({ entry: [], nodes: [agentNode('a')] })))).toEqual([
      FlowIssueCode.NoEntry,
    ]);
    expect(
      codes(validateFlow(workspace(), flow({ entry: ['ghost'], nodes: [agentNode('a')] }))),
    ).toEqual([FlowIssueCode.UnknownEntry]);
  });

  it('reports duplicate ids and dangling edges', () => {
    const issues = validateFlow(
      workspace(),
      flow({
        nodes: [agentNode('a'), agentNode('a')],
        edges: [
          { id: 'e', from: 'a', to: 'ghost', kind: EdgeKind.Always },
          { id: 'e', from: 'nowhere', to: 'a', kind: EdgeKind.Always },
        ],
      }),
    );

    expect(codes(issues)).toEqual([
      FlowIssueCode.DuplicateNodeId,
      FlowIssueCode.UnknownEdgeTarget,
      FlowIssueCode.DuplicateEdgeId,
      FlowIssueCode.UnknownEdgeSource,
    ]);
  });

  it('reports every problem at once rather than the first', () => {
    const issues = validateFlow(
      workspace(),
      flow({ nodes: [agentNode('a', { agent: 'ghost' }), agentNode('b', { agent: 'phantom' })] }),
    );

    expect(codes(issues)).toEqual([FlowIssueCode.UnknownAgent, FlowIssueCode.UnknownAgent]);
    expect(issues.map((issue) => issue.nodeId)).toEqual(['a', 'b']);
  });

  it('reports a tool the agent cannot use', () => {
    const issues = validateFlow(
      workspace(),
      flow({ nodes: [agentNode('a', { tools: ['execute_sql', 'Bash'] })] }),
    );

    expect(codes(issues)).toEqual([FlowIssueCode.IncompatibleTool, FlowIssueCode.UnknownTool]);
  });

  it('reports router candidates that are absent or unreachable', () => {
    const issues = validateFlow(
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

  it('reports a rejection edge that does not leave the node', () => {
    const issues = validateFlow(
      workspace(),
      flow({
        nodes: [agentNode('a', { approval: { required: true, onReject: 'b-a' } }), agentNode('b')],
        edges: [{ id: 'b-a', from: 'b', to: 'a', kind: EdgeKind.Always }],
      }),
    );

    expect(codes(issues)).toEqual([FlowIssueCode.UnknownRejectEdge]);
  });

  it('accepts the default rejection that just stops the run', () => {
    const issues = validateFlow(
      workspace(),
      flow({ nodes: [agentNode('a', { approval: { required: true } })] }),
    );

    expect(issues).toEqual([]);
  });
});
