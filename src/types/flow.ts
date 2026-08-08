import { type FlowNode } from './node.js';

/** A connection between two nodes. */
export interface Edge {
  id: string;
  from: string;
  to: string;
  kind: 'always' | 'conditional';
  /** Sandboxed JS expression over run-state; required when `kind` is `conditional`. */
  when?: string;
  label?: string;
}

/** Flow-wide settings. */
export interface FlowSettings {
  /** Global loop guard shared by all nodes unless overridden per node. */
  maxIterations: number;
  budgetUsd?: number | null;
}

/** A workflow graph, read from `.moirai/flows/<flow>.yaml`. */
export interface Flow {
  version: 1;
  id: string;
  name: string;
  description?: string;
  /** One or more start nodes. */
  entry: string[];
  settings: FlowSettings;
  nodes: FlowNode[];
  edges: Edge[];
}
