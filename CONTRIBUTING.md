# Contributing to @editorjs/document-model

Thanks for your interest in contributing! This repo is a Yarn 4 (Berry) workspaces monorepo containing the model-driven, collaboration-ready Editor.js engine. This guide covers local setup, day-to-day development, and — since this project practices **spec-driven development with [OpenSpec](https://github.com/Fission-AI/OpenSpec)** — how specs and change proposals fit into the workflow.

For a general, non-technical overview of ways to get involved, see the [Want to contribute?](README.md#want-to-contribute) section of the README and [editorjs.io/contributing](https://editorjs.io/contributing/).

## Getting started

**Prerequisites**
- Node.js `v26.15.1` (see [`.nvmrc`](.nvmrc) — use `nvm use` if you manage versions with nvm)
- Yarn `4.19.0` via [Corepack](https://yarnpkg.com/corepack) (`npm install -g corepack && corepack enable` — Node.js no longer bundles Corepack)

**Setup**

Clone with `git clone --recurse-submodules https://github.com/editor-js/document-model.git`, or initialize submodules in an existing clone before installing dependencies:

```bash
git submodule update --init
yarn install
```

Header is a workspace package, so `yarn install` needs its submodule directory. The install also sets up the Husky git hook (`yarn constraints` runs on pre-commit to keep workspace dependency versions consistent).

**Common commands** (from the repo root, across all packages):
```bash
yarn build        # build every package
yarn test          # run every package's test suite
yarn lint          # lint every package
yarn lint:fix       # lint and auto-fix every package
```

To work within a single package:
```bash
cd packages/model
yarn test
yarn test:coverage
yarn lint
```

Some packages (e.g. `model`) also run Stryker mutation testing via `yarn test:mutations`.

To try changes end-to-end, use the Vite playground:
```bash
cd packages/playground && yarn dev
```

The OT collaboration server can be run via Docker. It requires a `WSS_PORT` env var (defaults to `8080` if you set it, but `docker compose` needs it explicit) — create a `.env` file at the repo root with `WSS_PORT=8080`, then:
```bash
docker compose up
```

## Project structure

- `packages/model-types` — shared low-level types/event base classes (internal to `model`/`sdk`)
- `packages/sdk` — public contracts (`EventBus`, interfaces) that tools/plugins should depend on
- `packages/model` — the in-memory document model (`EditorJSModel`, `BlockNode`, `TextNode`, caret management)
- `packages/dom-adapters` — binds model nodes to DOM inputs
- `packages/collaboration-manager` — OT, batching, undo/redo, OT WebSocket client
- `packages/core` — orchestrator (IoC container, plugin/tool lifecycle, `EditorAPI`)
- `packages/ui` — default UI shell
- `packages/ot-server` — standalone WebSocket OT server
- `packages/playground` — manual testing sandbox
- `packages/tools/*` — built-in block/inline tools (paragraph, bold, italic, inline-link), each implementing `BlockTool`/`InlineTool` from `@editorjs/sdk`

New tools/plugins should depend on `@editorjs/sdk`, not `@editorjs/model` directly.

Architecture, data model, input handling, plugin lifecycle, collaboration, and event system docs live in [`docs/`](docs/README.md), with Mermaid diagrams in `docs/diagrams/`. Read the relevant page before making structural changes — and expect PRs that touch public APIs to require doc updates (see [Documentation](#documentation) below).

## Spec-driven development with OpenSpec

This repo's source-of-truth specs live in [`openspec/specs/`](openspec/specs) (one folder per package/area, e.g. `model`, `core`, `collaboration-manager`, `sdk`, `architecture`). Project-wide conventions for AI-assisted work are configured in [`openspec/config.yaml`](openspec/config.yaml), including:

- **TDD is required**: write a failing test first, then implement, then refactor.
- **Test naming**: use should-notation, e.g. `it('should return X when Y')`.
- **Proposals must cross-check `docs/`** and call out anything they supersede.

### When to write a change proposal

For any non-trivial change (new capability, breaking change, architectural shift, or anything that alters behavior described in `openspec/specs/`), start with an OpenSpec change proposal instead of jumping straight into code. Small fixes, typo corrections, and refactors that don't change behavior don't need one — use your judgment, and feel free to ask in a draft PR or issue if unsure.

### Workflow

The [OpenSpec CLI](https://github.com/Fission-AI/OpenSpec) (`@fission-ai/openspec`) drives this. `yarn install` installs the version this repo uses, so run it with `yarn openspec <command>`.

The agent skills described below call `openspec` directly. To use them, also install the CLI globally, in the version pinned in the root `package.json`:

```bash
npm install -g @fission-ai/openspec@2.4.2
```

Don't run `openspec update` with a 1.x version in this repo: it overwrites the skills and brings back the old `/opsx:*` commands.

Typical flow for a change:

1. **Explore** (optional) — think through the problem and requirements before committing to an approach.
2. **Propose** — create a change under `openspec/changes/<change-name>/` with `proposal.md` (what & why), `design.md` (how), and `tasks.md` (implementation steps):
   ```bash
   openspec new change "<change-name>"
   openspec status --change "<change-name>"
   ```
3. **Apply** — implement the tasks in `tasks.md`, following TDD as required by `openspec/config.yaml`.
4. **Verify** — check the implementation matches the proposal's specs and tasks before wrapping up.
5. **Archive** — when the last task is checked, the change is archived (`openspec archive <change-name>`) to move it into `openspec/changes/archive/` and fold its delta specs into `openspec/specs/`. On a PR this is done for you — see [Archiving at merge time](#archiving-at-merge-time) below.

Useful CLI commands while working on a change:
```bash
openspec list                       # list active changes/specs
openspec show <item-name>           # show a change or spec
openspec validate <item-name>       # validate a change/spec against its schema
openspec view                       # interactive dashboard
```

If you're using a coding agent in this repo, the same workflow is available as skills. In Claude Code, type `/openspec` and say what you want, or call a step directly: `/openspec-explore`, `/openspec-propose`, `/openspec-apply-change`, `/openspec-verify-change`, `/openspec-sync-specs`, `/openspec-archive-change`, `/openspec-update-change`, `/openspec-onboard`. They wrap the CLI above and keep proposal/spec/task files coherent as you iterate. They replace the `/opsx:*` commands, which OpenSpec 2 removed.

The skills are generated by OpenSpec into `.agents/skills/`, and `.claude/skills/` links to them. `openspec-generate-specs` is this project's own skill and lives in `.claude/skills/`.

- **Don't edit the generated skills**: `openspec update` overwrites them. You only need to run it after upgrading OpenSpec. It installs the workflows selected in your own OpenSpec settings, so if it removes the `verify` or `onboard` skill, select them with `openspec config profile` and run it again.
- **On Windows**, Git needs permission to create symbolic links. Turn on Developer Mode and run `git config core.symlinks true` before checking out the branch; otherwise the links become small text files and Claude Code doesn't find the skills.

Keep specs and code in sync: a PR that changes behavior covered by `openspec/specs/` without a corresponding proposal/archive will likely be asked to add one during review.

### Archiving at merge time

A change is archived **in its final PR**, right before merge, so the spec fold-in is reviewable and lands atomically with the code. CI enforces this:

- **The gate** (`OpenSpec archive gate`) fails a PR / merge-queue build when an active change has **every** task in its `tasks.md` checked but is still sitting in `openspec/changes/`. Changes with unchecked tasks pass, so a change spread across several PRs only needs to be archived in the PR that completes it. Run the same check locally with `node .github/scripts/openspec-archive-gate.mjs`.
- **The action** — a maintainer comments **`/archive`** on the PR (or `/archive <change-name>` when more than one change is complete). A workflow runs `openspec archive`, then commits the moved change + updated specs to the PR branch. Review that spec diff before merging.

To intentionally land completed code but defer archiving to a follow-up PR, leave the change's final task unchecked until you're ready to archive (task completion *is* the "ready to archive" signal). The `openspec:defer-archive` label additionally silences the informational gate on the PR itself.

**Authoring deltas so the fold is clean.** CI runs the `openspec archive` **CLI** — a deterministic tool, not the agent-driven `/openspec-archive-change` skill — so the fold is only as good as the delta. The authoring rules live in [`openspec/config.yaml`](openspec/config.yaml) (`rules.specs`) and surface to agents via `openspec instructions specs`. Two that bite most often:

- For `MODIFIED`/`REMOVED`/`RENAMED` requirements, the `### Requirement:` header must match the current `openspec/specs/<capability>/spec.md` **exactly** — a mismatch silently appends a duplicate instead of updating.
- For a **new** capability, start the delta spec with a `## Purpose` section. The CLI copies it into the new main spec; without it, the spec gets a `TBD` placeholder.

## Testing

- Tests are co-located with source as `*.spec.ts` (unit) and `*.integration.spec.ts` (integration), run with Jest.
- Name test cases in should-notation: `it('should return X when Y')`.
- Write the failing test before the implementation (TDD), per `openspec/config.yaml`.
- Some packages run Stryker mutation testing (`yarn test:mutations`); CI runs mutation tests on changed files for PRs and on all files for merge groups.

## Linting and code style

- ESLint (`eslint-config-codex`) is the source of truth for style; run `yarn lint` (or `yarn lint:fix`) before pushing.
- CI enforces `lint:ci` with zero warnings allowed per package.

## Commit messages

Recent history favors [Conventional Commits](https://www.conventionalcommits.org/)-style messages scoped to a package, e.g.:
```
fix(sdk): remove @/ alias from tsconfig
refactor(link): extract link inline tool into standalone package
```
Use a scope matching the package you changed where it makes sense (`model`, `core`, `sdk`, `collaboration-manager`, etc.).

## Documentation

Public API or architectural changes should be reflected in `docs/` (see the map in [`.github/agents/docs-updater.agent.md`](.github/agents/docs-updater.agent.md) for which doc/diagram pairs correspond to which parts of the codebase). Diagrams are Mermaid files in `docs/diagrams/` — keep node/class names in sync with actual TypeScript identifiers, and never invent methods or properties that don't exist.

## Dependency updates

| What | Who updates it | When |
|---|---|---|
| Major npm updates, new `0.x` minors and exact pins | Dependabot, one PR per group | Quarterly |
| npm security fixes | Dependabot, grouped into one PR | When an advisory is published, if security updates are enabled in the repository settings |
| GitHub Actions | Dependabot, one PR | Monthly |
| Minor, patch and transitive npm updates | By hand | As needed |
| Node.js, Yarn, `resolutions` and the `header` submodule with its `package.json` | By hand | As needed |

A `^0.x` range does not accept the next `0.x` minor. When you add such a dependency, or one pinned to an exact version, list it under `allow` in [`.github/dependabot.yml`](.github/dependabot.yml).

**A Dependabot PR fails `yarn dedupe --check`.** Dependabot does not run a full dedupe. Do it on its branch:

```bash
gh pr checkout <number>
git submodule update --init
yarn dedupe
git commit -m "chore: dedupe dependencies [dependabot skip]" yarn.lock
git push
```

`[dependabot skip]` lets Dependabot keep rebasing the PR. A rebase drops your commit, so run the dedupe last, right before merging.

**An update cannot be merged yet.** Instead of leaving the PR open, ignore the blocked versions in the config, with a comment that says what blocks them:

```yaml
    ignore:
      # eslint-config-codex supports only ESLint 9.
      - dependency-name: "eslint"
        versions: [">=10"]
```

Always set `versions`: without it, Dependabot stops proposing every new version of the package. Remove the entry once the blocker is gone. Dependabot pauses all updates when a PR stays open for 90 days and nobody interacts with it.

## Opening a pull request

- CI runs per affected package (lint, unit tests, build, and mutation tests where configured) — only packages whose files (or dependencies) changed will run.
- Make sure `yarn build`, `yarn test`, and `yarn lint` pass locally for any package you touched.
- If you changed dependencies, run `yarn dedupe` and commit the updated `yarn.lock`. CI fails when `yarn dedupe --check` finds duplicates or `yarn constraints` reports a violation.
- The `dependency review` check fails when your PR adds a dependency version with a known vulnerability of moderate severity or higher. See [Vulnerable dependencies](#vulnerable-dependencies).
- If your change is behavior-affecting, link the relevant OpenSpec change (or note that one wasn't needed and why).
- Keep PRs scoped to one package/concern where possible, matching the existing commit convention.

### Vulnerable dependencies

The `dependency review` check compares the PR with its base and fails if an added version has a known advisory of moderate, high or critical severity. Dev dependencies count too. Moving from one vulnerable version to another also fails. Versions that are already on `main` do not. The job summary lists each of these advisories and the first patched version.

To fix a failure, use the first option that works:

1. Update to a patched version. For a transitive dependency, update the package that requires it.
2. If that package's range excludes the patched version, force it with [`resolutions`](https://yarnpkg.com/configuration/manifest#field-resolutions) in the root `package.json`, then run `yarn install` and check that the package still works.
3. Leave the dependency out of the PR, or keep the version that is on `main`.

If none of these work, request an exception: add the advisory ID to `allow-ghsas` in [`dependencies.yml`](.github/workflows/dependencies.yml) in the same PR, with a comment that says why the risk is acceptable and when to remove the entry. A maintainer approves it by reviewing the PR. An entry applies to every package the advisory covers and to all later PRs, so remove it once a fix can be used.

## Getting help

- [Good First Tasks](https://github.com/codex-team/editor.js/issues?q=is%3Aopen+is%3Aissue+label%3A%22good+first+task%22)
- [Telegram Chat](https://t.me/codex_editor)
- Custom requirements: team@codex.so
