# Moirai — Core Specification (v0)

The engine that drives the `claude` CLI across a graph of nodes. This document is the
contract shared by `@moirai-ai/core`, `@moirai-ai/cli`, and `@moirai-ai/vscode-extension`.

Human-authored config is **YAML**; machine-written run logs are JSON/JSONL.

---

## 1. Execution model

- A **flow** is a directed graph of **nodes** connected by **edges**. It may contain
  conditional branches and loops.
- A **run** (domain name: **thread**) is one execution of a flow, identified by `runId`.
- Every node produces a **structured output** validated against its `outputSchema`.
  Outputs are stored in run-state and referenced by downstream nodes and edge conditions.
- Node contexts are **isolated**: each agent node run is a fresh `claude` session by default —
  across nodes, and across iterations of the same node (see 12.2) — so data travels only
  through run-state (templated into prompts), never via shared conversation context.
- Parallel branches fan out; joins **wait for all** incoming branches (barrier).

---

## 2. `.moirai/` directories (committed, except `history/`)

A workspace is a repository with a `.moirai/` directory. Beside it, the user has one of their own —
`~/.moirai/`, relocatable with `MOIRAI_HOME` — holding what belongs to a machine rather than to a
repository. Neither has to exist: a repository with no `.moirai` at all still runs, on the built-in
defaults and the default `claude` agent. `Workspace.init` writes the repository one.

```
<repository>/.moirai/     # this repository's settings, flows, and run history
  config.yaml            # settings; overrides the user's, key by key (section 3.1)
  agents.yaml            # agent registry; merged over the user's by id
  tools.yaml             # tool registry; merged over the user's by id
  flows/<flow>.yaml      # one file per flow (the graph) — never layered, always this repository's
  .env                   # optional, gitignored — local values for ${env:NAME}
  .gitignore             # written on init; ignores .env and history/
  history/               # gitignored by default
    <flowId>/<runId>/
      events.jsonl       # append-only event log (machine)
      state.json         # latest checkpoint for resume (machine)

~/.moirai/                # the user's own layer, shared by every repository on the machine
  config.yaml            # where `claude` lives, default model and effort, budgets
  agents.yaml            # agents to share across repositories
  tools.yaml             # tools to share across repositories
  .env                   # optional — machine-local values for ${env:NAME}
```

---

## 3. Config files (YAML)

### 3.1 `config.yaml`

```yaml
version: 1
claude:
  # resolution order: binPath -> autodetect newest bundle -> `claude` on PATH
  binPath: null
  permissionMode: default # default | acceptEdits | plan | dontAsk | ...
defaults:
  agent: claude
  model: sonnet
  effort: medium
budgets:
  perNodeUsd: null
  perRunUsd: null
  wallClockMs: null
resume:
  enabled: true # config-gated resumability
env:
  dotenvPath: .moirai/.env # optional; the dotenv file to load
  precedence: [dotenv, process] # earliest source wins; default = .env overrides the OS env
vars:
  projectName: moirai
  targetBranch: main
  dbUrl: ${env:DATABASE_URL} # secrets stay out of the committed file
```

**Layering.** The same file may sit in the user's directory and in the repository's. They are merged
**key by key** — the repository's value wins for the keys it sets, and everything it leaves out
falls through to the user's, then to the schema's own defaults. That is what lets a machine-wide
`claude.binPath` survive a repository config that only pins a model. Merging happens before
validation, so an absent key really is absent rather than a default that overwrites. `vars` merge by
name; `agents.yaml` and `tools.yaml` merge by `id`. Dotenv files layer the same way.

**Environment & variables.** `vars` are global variables usable in nodes as
`{{ vars.NAME }}` and in edge conditions as `vars.NAME`. String values may interpolate
`${env:NAME}` or `${env:NAME:-default}`, resolved at load time against a lookup built from
the optional `.moirai/.env` file and `process.env` in `env.precedence` order (default:
`.env` wins, so a committed default can be overridden locally). An unresolved reference
without a default is a load-time error. `.moirai/.env` is gitignored; prefer passing
secrets to tool-server `env` rather than into prompts.

### 3.2 `agents.yaml` — agent registry

```yaml
version: 1
agents:
  - id: claude # referenced by agent nodes
    adapter: claude-cli # the only adapter for now; routes to `claude`
    binPath: null # per-agent override of the resolved binary
    defaults: # optional; each field falls back to config.yaml `defaults`
      model: sonnet
      effort: medium
    builtinTools: [Read, Write, Edit, Bash, Glob, Grep, WebSearch, WebFetch]
```

### 3.3 `tools.yaml` — custom tool registry (MCP)

```yaml
version: 1
tools:
  - id: execute_sql # referenced by a node's `tools` field
    kind: mcp
    compatibleAgents: [claude] # attachment is validated against this
    server:
      name: sql # -> tool call name mcp__sql__execute_sql
      transport: stdio # stdio | http
      command: node
      args: [./mcp/sql-server.mjs]
      env:
        DB_URL: ${env:DB_URL}
```

Attaching this tool to a node contributes at runtime:

- `--allowedTools "mcp__sql__execute_sql"`
- an entry in an assembled `--mcp-config` (only the attached servers) + `--strict-mcp-config`.

### 3.4 `flows/<flow>.yaml` — the graph

```yaml
version: 1
id: build-feature
name: Build feature
description: Research -> choose -> implement -> test -> review -> verify
entry: [research] # one or more start nodes
settings:
  maxIterations: 25 # global loop guard
  budgetUsd: null
nodes: [] # section 4
edges: [] # section 5
```

---

## 4. Node model

### Common fields (all node types)

```yaml
id: review
type: agent # agent | script | router | userInput
name: Code review
description: Reviews the implementation against the plan.
outputSchema: {} # JSON Schema (as YAML). REQUIRED — inter-node contract
approval: # optional post-node approval gate
  required: false
  message: Approve to continue routing.
  onReject: stop # stop | <edgeId>
guards: # optional per-node limits
  timeoutMs: 600000
  maxIterations: 3 # per-node loop guard (overrides flow default)
```

### 4.1 `agent` node

```yaml
type: agent
agent: claude # agent registry id; optional — falls back to defaults.agent
model: opus # overrides agent default
effort: high # low | medium | high | xhigh | max
thinking: true # injects an extended-thinking trigger
systemPrompt:
  mode: append # append | replace
  text: You are a senior reviewer.
tools: [execute_sql] # subset of the agent's available tools
prompt: Review {{outputs.implement.diff}} against {{outputs.plan.spec}}.
keepContext: false # keep the node's context between iterations (default false)
interaction:
  clarify: true # attach the `ask_user` MCP bridge (see section 8.1)
guards:
  maxBudgetUsd: 1.0
  maxTurns: 20
outputSchema:
  type: object
  properties:
    status: { enum: [passed, failed] }
    issues: { type: array, items: { type: string } }
  required: [status]
```

### 4.2 `script` node (no LLM)

Runs an arbitrary command in any language. Receives input JSON on stdin, must print
output JSON (validated against `outputSchema`) on stdout.

```yaml
type: script
command: python3
args: [scripts/fetch_metrics.py]
cwd: .
input: '{{outputs.research.candidates}}' # serialized to stdin as JSON
guards: { timeoutMs: 120000 }
outputSchema:
  type: object
  properties: { rows: { type: array } }
```

### 4.3 `router` node (LLM chooses the path)

An agent node whose output is constrained to a choice among candidate targets. The engine
routes to the returned node id(s) instead of evaluating edge conditions.

```yaml
type: router
agent: claude
prompt: Given {{outputs.verify.report}}, choose the next step.
candidates: [research, implement, done]
outputSchema:
  type: object
  properties:
    next: { type: array, items: { enum: [research, implement, done] } }
    rationale: { type: string }
  required: [next]
```

### 4.4 `userInput` node

Explicitly collects input from the user (choice and/or free-form) and writes it to state.

```yaml
type: userInput
prompt: Which solution should we implement?
options: ['{{outputs.research.candidates}}'] # dynamic or static
allowFreeform: true
outputSchema:
  type: object
  properties: { choice: { type: string } }
```

---

## 5. Edges & routing (A: sandboxed JS expression)

```yaml
- id: review-to-verify
  from: review
  to: verify
  kind: conditional # always | conditional
  when: outputs.review.status === 'passed'
  label: passed
```

- **Edge condition language**: a sandboxed **JS expression** parsed with `jsep` and walked
  by a custom evaluator over the context `{ outputs, input, answers, iteration }`.
  Allowed: property access, comparison / logical / arithmetic operators, literals, `in`.
  Denied: function/method calls, assignment, `this`, any global. No `eval` / `new Function`.
- **Router nodes** bypass edge conditions: their `next` output selects successors directly.
- **Named outcomes** (`passed`/`failed`) are just values in a node's `outputSchema`; edges
  reference them via `when`. No magic strings in the engine.
- Multiple matching edges from one node => parallel fan-out.

---

## 6. Data flow between nodes (C: `{{ }}` templating)

- After a node succeeds, its validated output is stored at `outputs[nodeId]`.
- Templating resolves `{{ outputs.<id>.<path> }}`, `{{ input.<path> }}`, `{{ answers.<id> }}`,
  and `{{ vars.<name> }}` against run-state. At run time a reference that resolves to nothing
  renders as `null` rather than failing the node; validation is what catches the mistakes worth
  catching — a reference to a node the flow has not got, a variable the workspace has not
  declared, or a namespace that is not run state at all (section 12).
- **Fan-out**: one output may feed many parallel successors (same or different agents).
- **Fan-in (wait-all)**: a node with multiple incoming edges runs only after all upstream
  source nodes reach a terminal success state; all their outputs are available in `outputs`.

---

## 7. Node lifecycle (state machine)

```
pending -> ready -> running -+-> awaitingInput ----(answer)----> running
                             +-> awaitingApproval -(approve)---> (route) -> succeeded
                             |                    \(reject)----> onReject
                             +-> succeeded
                             +-> failed
                             +-> canceled
skipped   (branch not taken)
```

- `awaitingInput`: agent called `ask_user` -> run pauses -> `run.answer()` -> the answer is
  returned to the agent as the tool result -> the agent continues (same session).
- `awaitingApproval`: node has `approval.required` -> pauses after producing output ->
  `run.approve()` routes onward, `run.reject()` follows `onReject`.
- Loops: per-node iteration counter; exceeding `maxIterations` -> node `failed`
  (or a designated overflow edge).

---

## 8. Human-in-the-loop protocols

### 8.1 Clarify — `ask_user` MCP bridge (B: option 2)

When `interaction.clarify` is on, core injects a private MCP server **`moirai-ask`** into
that node's `--mcp-config` and allows `mcp__moirai__ask_user`. Flow:

1. core spawns `claude`; `claude` spawns the `moirai-ask` stdio server (its own child).
2. `moirai-ask` receives the socket path via `env: { MOIRAI_IPC: <unix-socket> }` and
   connects back to core.
3. The agent calls `ask_user({ prompt, options?, allowFreeform? })` mid-run.
4. `moirai-ask` forwards it over the IPC socket; core emits `node.question`, sets the node
   to `awaitingInput`, and blocks the tool call.
5. On `run.answer(nodeId, value)`, core sends the answer back; `moirai-ask` returns it as
   the tool result; the agent continues **in the same session** (no `--resume`).

Supports several questions per node naturally (each is one tool round-trip).

### 8.2 Approval — post-node gate (scenario 2)

`node.approval.required` -> core emits `node.approvalRequest` with the node output ->
waits for `run.approve(nodeId)` or `run.reject(nodeId, { reason })`.

Together these cover the two required scenarios:

1. reason -> ask -> wait -> answer -> continue (8.1)
2. decide -> approve/reject -> route to next / stop (8.2)

### 8.3 Pause — holding a node or the whole run

`run.pause({ nodeId?, reason? })` holds one node; with no `nodeId` it holds every node of the
run. A held node is dropped from the scheduler's race and any start owed to it is kept back,
while every other branch keeps running — pausing one parallel branch never pauses the others.
The node's own process is not signalled: it keeps going, but nothing pulls its stream, so its
events are delivered, in order, once `run.resume({ nodeId?, reason? })` lifts the pause. Each
pause is announced as its own `run.paused`, queued in the order raised, and lifted by its own
`run.resumed`; a run cannot finish while any pause is in force, and `run.cancel()` lifts them
all. Node lifecycle states are untouched — a pause is run-level bookkeeping, not a node state.

---

## 9. Agent node -> `claude` flag mapping

| Node field                     | CLI                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------- |
| `agent`                        | selects adapter -> resolves the `claude` binary                                              |
| `model`                        | `--model <model>`                                                                            |
| `effort`                       | `--effort <level>`                                                                           |
| `thinking: true`               | inject an extended-thinking trigger into the prompt                                          |
| `systemPrompt {mode: append}`  | `--append-system-prompt <text>`                                                              |
| `systemPrompt {mode: replace}` | `--system-prompt <text>`                                                                     |
| `tools[]` (builtin)            | `--allowedTools "Read,Bash(...),..."`                                                        |
| `tools[]` (mcp)                | `--allowedTools "mcp__<srv>__<tool>"` + assembled `--mcp-config` + `--strict-mcp-config`     |
| `interaction.clarify`          | inject `moirai-ask` MCP server + allow `mcp__moirai__ask_user`                               |
| `guards.maxBudgetUsd`          | `--max-budget-usd <n>`                                                                       |
| `guards.maxTurns`              | `--max-turns <n>`                                                                            |
| `outputSchema`                 | `--json-schema '<schema>'` -> read `structured_output`                                       |
| `keepContext: false` (default) | a new session each run (see 12.2)                                                            |
| `keepContext: true`            | `--resume <sessionId>` — the node's own last session                                         |
| `resume.enabled: false`        | `--no-session-persistence` (see 12.1)                                                        |
| always                         | `--output-format stream-json --verbose`, `--permission-mode <mode>`, `--add-dir <workspace>` |

---

## 10. Architecture & transport (D: option 2)

```
  @moirai-ai/cli  ── imports ──►  @moirai-ai/core  (library)
                                    ▲
  @moirai-ai/vscode-extension ──JSON-RPC 2.0 (stdio)──►  moirai-engine  (core's server bin)
                                    │
                            spawns `claude` per agent node
                                    │
                       claude spawns `moirai-ask` (MCP) ──IPC socket──► core
```

- `@moirai-ai/core` — the engine library (modules **config / graph / scheduler / routing /
  lifecycle / runner / state**) plus two bins:
  - **`moirai-engine`** — a JSON-RPC 2.0 stdio server (LSP-style, `vscode-jsonrpc`).
  - **`moirai-ask`** — the private MCP bridge for `ask_user` (section 8.1).
- `@moirai-ai/cli` — imports core in-process; renders events in the terminal; prompts for
  answers/approvals.
- `@moirai-ai/vscode-extension` — JSON-RPC client of `moirai-engine`; renders the canvas and
  the question/approval panels.
- Events are always also appended to `events.jsonl`, regardless of transport.

### JSON-RPC surface (engine server)

Requests: `run/create`, `run/start`, `run/answer`, `run/approve`, `run/reject`,
`run/pause`, `run/resume`, `run/cancel`, `flow/validate`.
Notifications (server -> client): mirror the event table in section 11.

---

## 11. Event protocol (core -> CLI & extension)

Core exposes a typed async event stream (also serialized to `events.jsonl` and mirrored as
JSON-RPC notifications). One protocol, two consumers.

| Event                              | Payload                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `run.started`                      | `{ runId, flowId }`                                                     |
| `node.state`                       | `{ nodeId, state, iteration }`                                          |
| `node.token`                       | `{ nodeId, text }` (streamed deltas)                                    |
| `node.toolUse` / `node.toolResult` | `{ nodeId, tool, input/output }`                                        |
| `node.thinking`                    | `{ nodeId, text }`                                                      |
| `node.output`                      | `{ nodeId, output }`                                                    |
| `node.cost`                        | `{ nodeId, usd, usage }`                                                |
| `node.session`                     | `{ nodeId, sessionId }` — announced as the node's session opens         |
| `node.question`                    | `{ nodeId, prompt, options?, allowFreeform }` -> reply via `run.answer` |
| `node.approvalRequest`             | `{ nodeId, message, output }` -> reply via `run.approve/reject`         |
| `run.paused` / `run.resumed`       | `{ nodeId?, reason }` (no `nodeId` = the whole run, see 8.3)            |
| `run.finished`                     | `{ status, totals: { usd, ms, nodes } }`                                |
| `error`                            | `{ nodeId?, message, cause }`                                           |

---

## 12. Public `@moirai-ai/core` API (TypeScript surface)

A workspace is the way in: it reads the layers of section 2 and hands out flows and runs. Reading
touches the filesystem, so everything that does is asynchronous.

```ts
class Workspace {
  readonly rootDir: string; // the repository root, not its `.moirai`
  readonly config: MoiraiConfig;
  readonly agents: ReadonlyMap<string, AgentDefinition>;
  readonly tools: ReadonlyMap<string, ToolDefinition>;

  static init(rootDir: string): Promise<InitResult>; // scaffold `.moirai/`
  static load(rootDir: string, opts?): Promise<Workspace>;
  static resumeRun(rootDir: string, runId: string, opts?): Promise<Run>; // from history (12.1)

  loadFlow(flowId: string): Promise<Flow>;
  listFlows(): Promise<FlowSummary[]>; // id, name, description, path
  validateFlow(flow: Flow): FlowIssue[]; // reports, never throws
  createRun(flow: Flow, opts?: { input?: JsonValue; runId?: string }): Run;
}
```

A run touches no file until it is started: `createRun` only assembles it, and the history it writes
to is opened when the run starts and closed when it ends. `createRun` and `resumeRun` also take the
injectables a caller may need to substitute —
`getAdapter`, `spawn`, `signal`, `now` — which is how a CLI wires cancellation and how tests drive
a run without spawning anything.

```ts
interface Run {
  readonly id: string;
  watchEvents(): AsyncIterable<MoiraiEvent>; // or .on(event, cb)
  answer(nodeId: string, value: unknown): void;
  approve(nodeId: string): void;
  reject(nodeId: string, opts?: { reason?: string }): void;
  pause(opts?: { nodeId?: string; reason?: string }): void; // no nodeId = the whole run
  resume(opts?: { nodeId?: string; reason?: string }): void;
  cancel(): void;
  start(): Promise<RunResult>;
}
```

The package exports exactly this surface and nothing else: what a host needs to load a workspace,
run a flow, follow what it reports, and plug in its own adapter or store. The scheduler's
collaborators, run-state, the condition evaluator, templating, the file-layout helpers, and the
shared utilities are internal, and change without a breaking release.

Internal modules by subsystem: **workspace** (the `.moirai` layers, flows, and runs),
**config** (schemas + env/vars resolution), **flows** (graph model and validation),
**scheduler** (the graph walk in `executor`, beside the signal race, pause book, node invoker,
tally, and recorder it coordinates; plus run-state and HITL), **routing** (edge conditions +
router decisions),
**runner** (adapters, claude stream-json), **history** (checkpoints + event log).

### 12.1 Resuming an interrupted run

A run can end without finishing — the editor is closed, the engine is killed, the machine
dies. When `resume.enabled` is on (section 3.1), core checkpoints every run so it can be
picked up where it stopped; when it is off, nothing is checkpointed and `resumeRun` fails.

**Checkpoint.** `state.json` is rewritten atomically (temp file + rename) after each state
change: schema version, `runId`/`flowId`, resolved vars and run input, per node its state,
iteration, output and adapter session id, the edge-signal map that wait-all joins and loop
re-arms are rebuilt from, running totals, and the pauses in force (`{ nodeId?, reason }`;
their promises are re-raised on rehydration). `events.jsonl` is the append-only log the UI
replays from.

**Rehydration.** `Workspace.resumeRun(rootDir, runId)` finds the run by the flow directory its
history was filed under — the run id alone is enough — restores that state, and hands back a `Run`
that is **already paused run-wide** — the same hold section 8.3 describes, so recovery and an ordinary resume
travel the same path: the caller sees a run that is open and idle, and one `run.resume()`
releases it. Nodes are picked up by the state they were checkpointed in:

- `succeeded` / `skipped` / `failed` — kept as they are; their outputs feed downstream nodes.
- `awaitingApproval` — nothing is re-run; the stored output is re-announced as
  `node.approvalRequest`.
- `running` / `awaitingInput` — the node's process died with its parent, so the node is
  re-entered: with `--resume <sessionId>` when a session id was checkpointed and the adapter
  supports it, and from a fresh invocation otherwise. An `awaitingInput` question cannot
  survive on its own — it lived in a tool call of the dead process — so it is asked again by
  the re-entered node.

This is why `--no-session-persistence` is tied to `resume.enabled` (section 9): a run whose
sessions were never persisted cannot re-enter its nodes, only restart them.

### 12.2 Node context between runs

A node's session lives exactly as long as the node is in flight. Reaching a terminal state —
`succeeded`, `failed`, `skipped`, `canceled` — scratches it, so a node reached again starts with
a clean context and cannot read what a previous run of itself said. That is what a loop like
`… -> write code -> … -> write code` needs: each iteration argues from the flow's state, not from
the transcript of the last one.

Two things deliberately survive: a node that sets `keepContext: true` continues its own last
session, and a node being re-entered after an interruption continues the session it was cut off
in (section 12.1) — that is the same run of the node, not a new one. Node **outputs** are never
cleared by a new iteration; loop conditions are written against them.

Every session a run opens is recorded in its checkpoint, so tearing a run's history down can
clean up the persisted sessions it left behind.

---

## 13. `claude` binary resolution

1. `config.claude.binPath` (explicit override), then
2. autodetect newest under
   `~/Library/Application Support/Claude/claude-code/<version>/claude.app/Contents/MacOS/claude`
   (and `claude-code-vm/<version>/claude`), then
3. `claude` on `PATH`.

Verified against bundled **2.1.219**; all required flags present.
