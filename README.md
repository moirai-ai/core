# @moirai-ai/core

The Moirai orchestrator engine. It drives the [Claude Code](https://claude.com/claude-code)
CLI as a subprocess across a graph of nodes — agent, script, router, and user-input — with
conditional edges, loops, parallel fan-out, human-in-the-loop, and per-node role isolation.

> **Status:** early development. The public API is not yet stable.

Moirai runs agents through the `claude` CLI on your existing subscription, so orchestration
does not consume metered API tokens. Each agent node is a fresh, isolated `claude` session;
data crosses nodes only through validated structured outputs.

## Design

The full engine contract lives in [`docs/SPEC.md`](./docs/SPEC.md): the graph and node model,
the `.moirai/` configuration files (YAML), the node lifecycle, the event protocol, and the
mapping from node fields to `claude` CLI flags.

Internal modules are split by subsystem:

| Module      | Responsibility                                                       |
| ----------- | -------------------------------------------------------------------- |
| `config`    | loading `.moirai/` config, env/dotenv resolution, and `vars`         |
| `graph`     | graph model, node/edge/condition types, schema, parsing & validation |
| `scheduler` | executor — running nodes, parallel fan-out, wait-all join            |
| `routing`   | edge-condition evaluation and router decisions                       |
| `lifecycle` | HITL pause, guardrails, cancellation, termination                    |
| `runner`    | agent runner — resolving the `claude` binary, flags, streamed output |
| `state`     | run state, event log, history, and checkpoint/resume                 |

## Packages in the ecosystem

- `@moirai-ai/core` — this engine (library + `moirai-engine` JSON-RPC server + `moirai-ask` bridge).
- `@moirai-ai/cli` — author and run workflows from the terminal.
- `@moirai-ai/vscode-extension` — a visual canvas editor and runner for VS Code.

## Development

```bash
yarn install
yarn build # SWC dual build (ESM + CJS) plus type declarations
yarn typecheck
yarn lint
yarn test
```

## License

[MIT](./LICENSE) © Oleg Putseiko
