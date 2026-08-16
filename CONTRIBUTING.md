# Contributing to `@moirai-ai/core`

Thanks for contributing! This covers how the project is set up and the conventions it follows.

## Getting started

- **Node** via [Volta](https://volta.sh) (pinned; supported 20–25).
- **Yarn Berry** (`nodeLinker: node-modules`) — use `yarn`, not `npm`. `yarn install` also installs
  the git hooks (through a local Yarn plugin, since Yarn Berry doesn't run `prepare`). A pre-commit
  hook formats staged files.

## Commands

| Command                      | What it does                          |
| ---------------------------- | ------------------------------------- |
| `yarn typecheck`             | `tsc --noEmit` over `src` and `tests` |
| `yarn lint --max-warnings=0` | ESLint (must be warning-free)         |
| `yarn test`                  | Jest                                  |
| `yarn build`                 | Clean → SWC (ESM + CJS) → `tsc` types |
| `yarn format` / `format:fix` | Prettier check / write                |

`yarn typecheck`, `yarn lint --max-warnings=0`, `yarn test`, and `yarn build` must all pass before a
pull request.

## Code style

Style is enforced by tooling — treat it as the source of truth rather than memorizing rules:

- **Prettier** formats the code (staged files are formatted on commit).
- **ESLint** (the shared
  [`eslint-config-woofmeow`](https://www.npmjs.com/package/eslint-config-woofmeow)) enforces the lint
  rules, including member ordering.

A few architectural conventions the tools don't cover:

- **Zod schemas are the source of truth** for validation; derive types from them with `z.infer`.
- **Model state and lifecycle as classes; write pure logic as functions.** Keep class internals
  hard-private (`#`).
- **Prefer type-safe narrowing over casts.**
- **Write for the next reader:** full, unabbreviated names and clear control flow.

## Tests

Jest runs in ESM mode. Tests are typechecked but not linted (ESLint covers `./src`).

## Commits & pull requests

- **Conventional Commits with a scope** (e.g. `feat(scheduler): …`), enforced by commitlint.
- Keep commits **atomic** — one change each.
- A branch opens **one** pull request into `canary`; once CI is green it's merged, and the next
  branch starts from `canary`. `canary` merges to `main` for releases.
