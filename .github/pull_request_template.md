<!--
⚠️ IMPORTANT:

1. Your PR title MUST follow the Conventional Commits standard (e.g., "feat(scheduler): enforce per-node budgets").
2. Your PR MUST be targeted against the 'canary' branch. PRs targeting 'main' will be closed.
-->

📝 **Description**

<!-- Please include a summary of the changes and the related issue. Describe the rationale behind adding, modifying, or removing engine behavior — node execution, scheduling, run state, or the `.moirai` contract. -->

🔗 **Related Issue**

<!-- If this PR fixes an open issue, please link it here (e.g., "Closes #123"). -->

🔍 **Type of Change**

<!-- Please delete options that are not relevant. -->

- [ ] 🐛 Bug fix (non-breaking change which fixes an issue, e.g., a node that never re-enters after a resume)
- [ ] ✨ New feature (e.g., a node type, a CLI adapter, or a scheduler capability)
- [ ] 💥 Breaking change (e.g., a change to the event protocol, a config or flow schema, or the public API)
- [ ] 📚 Documentation update (including `docs/SPEC.md`)
- [ ] 🛠️ Refactoring / Chore (e.g., dependency updates, internal scripts)

✅ **Checklist**

<!-- Please review this checklist before submitting your PR. -->

- [ ] I have targeted the `canary` branch.
- [ ] My PR title follows the Conventional Commits standard.
- [ ] I have read the `CONTRIBUTING.md` document.
- [ ] I have run `yarn install` to ensure lockfile integrity (if dependencies changed).
- [ ] I have run `yarn typecheck` and `yarn build` successfully.
- [ ] I have run `yarn test` and all tests passed.
- [ ] I have run `yarn lint:strict` and my changes generate no new linting or formatting errors.
- [ ] I have updated `docs/SPEC.md` if this PR changes the engine contract.

🧪 **How Has This Been Tested?**

<!-- Please describe how you verified your changes. -->

- [ ] Added or updated Jest tests in the `tests/` directory.
- [ ] Verified against a real `claude` invocation (if this PR touches the runner or an adapter).
- [ ] Manually ran a flow from a scratch workspace and inspected the emitted events and checkpoint.
- [ ] ...
