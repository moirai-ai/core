import { type AgentDefinition } from '../agents/model.js';
import { type MoiraiConfig } from '../config/model.js';
import { type Flow } from '../flows/model.js';
import { type ToolDefinition } from '../tools/model.js';
import { type FlowSummary, listFlows, loadFlow } from './flows.js';
import { type LoadWorkspaceOptions, loadWorkspaceParts, type WorkspaceParts } from './load.js';
import { type FlowIssue, validateFlow } from './validate.js';

/**
 * A repository set up for Moirai: where it is, how it is configured, and what its flows may draw
 * on. Settings arrive in layers — the schema's own defaults, then the user's `~/.moirai`, then the
 * repository's `.moirai` — each overriding the one before it key by key, so a machine-wide
 * `claude.binPath` survives a repository that only pins its own model. No layer has to exist: a
 * repository with no `.moirai` at all still loads, with the built-in defaults and the default
 * `claude` agent. Flows are deliberately not layered; they belong to the repository.
 */
export class Workspace {
  /** The root of the repository, not its `.moirai` directory. */
  readonly rootDir: string;
  readonly config: MoiraiConfig;

  // The registries a flow's nodes are resolved against.
  readonly agents: ReadonlyMap<string, AgentDefinition>;
  readonly tools: ReadonlyMap<string, ToolDefinition>;

  private constructor(parts: WorkspaceParts) {
    this.rootDir = parts.rootDir;
    this.config = parts.config;
    this.agents = parts.agents;
    this.tools = parts.tools;
  }

  /** Read the workspace rooted at `rootDir`, layering its settings as described above. */
  static async load(rootDir: string, options: LoadWorkspaceOptions = {}): Promise<Workspace> {
    return new Workspace(await loadWorkspaceParts(rootDir, options));
  }

  /** Read one of the workspace's flows, by the id its file carries. */
  loadFlow(flowId: string): Promise<Flow> {
    return loadFlow(this.rootDir, flowId);
  }

  /** List the workspace's flows by name, reading only enough of each file to name it. */
  listFlows(): Promise<FlowSummary[]> {
    return listFlows(this.rootDir);
  }

  /** Check a flow against this workspace's registries, reporting every problem rather than one. */
  validateFlow(flow: Flow): FlowIssue[] {
    return validateFlow(this, flow);
  }
}
