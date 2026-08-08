import { parseFlow } from '../../src/flows/parse.js';
import { ValidationError } from '../../src/utils/errors.js';

const VALID_FLOW = `version: 1
id: build
name: Build feature
entry: [research]
nodes:
  - id: research
    type: agent
    name: Research
    agent: claude
    prompt: Do research.
    outputSchema: { type: object }
  - id: fetch
    type: script
    name: Fetch metrics
    command: node
    outputSchema: { type: object }
  - id: route
    type: router
    name: Route
    agent: claude
    prompt: Choose the next step.
    candidates: [research, done]
    outputSchema: { type: object }
  - id: ask
    type: userInput
    name: Ask user
    prompt: Which option?
    outputSchema: { type: object }
edges:
  - id: e1
    from: research
    to: fetch
    kind: always
  - id: e2
    from: fetch
    to: route
    kind: conditional
    when: outputs.fetch.ok === true
`;

describe('parseFlow', () => {
  it('parses all node kinds via the discriminated union and defaults settings', () => {
    const flow = parseFlow(VALID_FLOW, 'flows/build.yaml');

    expect(flow.nodes).toHaveLength(4);
    expect(flow.settings.maxIterations).toBe(25);
    expect(flow.nodes.map((node) => node.type)).toEqual(['agent', 'script', 'router', 'userInput']);
  });

  it('rejects an unknown node type', () => {
    const yaml = `version: 1
id: f
name: F
entry: [x]
nodes:
  - id: x
    type: bogus
    name: X
    outputSchema: { type: object }
`;
    expect(() => parseFlow(yaml, 'flows/f.yaml')).toThrow(ValidationError);
  });

  it('rejects a conditional edge without a when expression', () => {
    const yaml = `version: 1
id: f
name: F
entry: [a]
nodes:
  - id: a
    type: agent
    name: A
    prompt: hi
    outputSchema: { type: object }
edges:
  - id: e
    from: a
    to: a
    kind: conditional
`;
    expect(() => parseFlow(yaml, 'flows/f.yaml')).toThrow(/when/u);
  });

  it('rejects an agent node missing its prompt', () => {
    const yaml = `version: 1
id: f
name: F
entry: [a]
nodes:
  - id: a
    type: agent
    name: A
    outputSchema: { type: object }
`;
    expect(() => parseFlow(yaml, 'flows/f.yaml')).toThrow(ValidationError);
  });

  it('rejects unknown node keys', () => {
    const yaml = `version: 1
id: f
name: F
entry: [a]
nodes:
  - id: a
    type: agent
    name: A
    agent: claude
    prompt: hi
    outputSchema: { type: object }
    bogus: 1
`;
    expect(() => parseFlow(yaml, 'flows/f.yaml')).toThrow(/bogus/u);
  });

  it('rejects unknown edge keys', () => {
    const yaml = `version: 1
id: f
name: F
entry: [a]
nodes:
  - id: a
    type: agent
    name: A
    agent: claude
    prompt: hi
    outputSchema: { type: object }
edges:
  - id: e
    from: a
    to: a
    kind: always
    bogus: 1
`;
    expect(() => parseFlow(yaml, 'flows/f.yaml')).toThrow(/bogus/u);
  });
});
