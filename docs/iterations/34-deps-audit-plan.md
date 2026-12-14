# Iteration 34 — Dependency audit: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/adf:deps-audit` takes a web project from a scan of its lock file to a merge request in which no gate finding is left, the build and the whole suite pass, and each finding that scripts could not close carries the developer's ruling.

**Architecture:** A third change schema, `deps`, next to `full` and `quick`: one artifact `deps.md`, no apply, verify or specs, the quick path's branch, worktree, merge request, one review round and archive. One CLI, `scripts/deps.mjs`, over pure modules in `scripts/lib/deps/`: `manager` (which package manager, its commands), `semver`, `exec` (commands with logs), `scan` (osv-scanner, KEV, EPSS, scope, class), `plan`, `apply` (batch, restore, bisect), `converge`, `residual`, `report`. The model is dispatched twice: `deps-residual` (a read-only role with its own reply schema) and the review stage's one round, which gets a dependency context section.

**Tech Stack:** Node 20+, standard library only (`fetch` for KEV and EPSS), `node:test`, real git repositories in the specs (`__tests__/git-host.mjs`), a stub runner and a stub fetcher for every outside command and request. `osv-scanner` v2 on the developer's PATH, never in the tests.

**Spec:** `docs/iterations/34-deps-audit.md`

## Global Constraints

- Generic only: no names of usage projects and no host paths in plugin code, tests or docs. Fixture packages are real public names (`lodash`, `minimist`) or `pkg-a`, `pkg-b`.
- Every deterministic step is a script; the model only reasons. The model never decides a class, a priority, a version, a count, a path or a verdict.
- Each change has tests. Chain `npm test && git commit`, never `;`. Run tests with `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test`.
- Conventional Commits. Push after each commit. Never force-push. Never `git stash`. No `Co-Authored-By` trailer and no tool credit.
- Branch `feat/34-deps-audit` in the main checkout; one pull request into `main`. Never touch `.claude/worktrees/`.
- The core `adf` version stays 0.23.0 until the release. `CHANGELOG.md` has no `## [Unreleased]` heading: Task 1 adds it above `## [0.23.0]`, with `### Added`, `### Changed`, `### Fixed` as needed. `adf-english-check` changes in Task 4 (its `CORE_COMMIT_SCRIPTS`): bump its `plugin.json` patch version and its marketplace entry, then run `node scripts/manifests.mjs`.
- A flow change updates its guide pages in the same commit; `npm test` runs `check-guide`.
- Repository text is English, in the short controlled style of the existing docs. No Cyrillic under `plugins/adf/schema/`, `skills/`, `host/` (`schema.spec.mjs`).
- `flow-regression.spec.mjs`: every new script file (also under `lib/deps/`) is named by basename in a spec; no MUST/NEVER/ALWAYS/DO NOT sentence is stated on two surfaces (`schema/instructions`, `schema/prompts`, `agents/`, `host/`, each `SKILL.md`); no count literals such as "three steps" on those surfaces.
- JSON schemas use only the keywords of `lib/json-schema.mjs` `KNOWN` (no `format`, `maximum`, `oneOf`, `anyOf`). A date is `pattern: "^\\d{4}-\\d{2}-\\d{2}$"`.
- `deps.mjs` follows the CLI pattern of `scripts/quick.mjs` (`run(argv, deps)`, `UsageError`, `Refusal`, JSON on stdout, exit 0/1/2), except that `run` is `async` because of `fetch`; the main block awaits it.

## Rulings on what the design leaves open, and on drift since 19fdab8

1. **Logs go under `adf/changes/<name>/deps/logs/`, and the flow ignores them** (the developer's decision, 2026-12-14). `host-files.mjs` `IGNORED` gains `adf/changes/*/deps/logs/`; `/adf:init` adds it as today, and `/adf:update apply` now calls `ignoreLocalDirs` in the update worktree and commits `.gitignore` when it added a line. `apply` runs from `<clones.new>` (`skills/update/SKILL.md:102`), so the new list reaches a project on the update to this release. `runlog.mjs collect` copies `adf/changes/<name>/` whole, ignored files included, so it packs the logs. The committed JSON records sit next to them in `adf/changes/<name>/deps/`.
2. **The verification agent is the review stage's one round** (D7). Archive requires a PASS `review.md` from `review-state.mjs` for every change. The `deps` cycle runs the quick review path; `deps.mjs review-context` writes `.superpowers/sdd/<change>/deps/review-context.md` (the changelog ranges, the plan, the unplanned dependency changes), and `review.mjs input` appends it to the reviewer's payload for a `deps` change. The reviewer's findings use the existing `review-findings.schema.json`. No `deps-verify.schema.json`.
3. **One review round for `deps`**, as for quick: `review-state.mjs` reads the cycle with `oneRoundCycle(root, change)` (`quick` or `deps`), and for `deps` the tests record is `.superpowers/sdd/<change>/deps/tests.json`, written by `deps.mjs tests` in the shape of `quick/tests.json` (`{ command, commit, status, output }`), with the whole suite and the build.
4. **Debt has no due date** (`contract/debt-format.md`). An open Medium or Low runtime finding and a `debt` ruling become a ledger `debt` record (`what`, `reason`) written by `deps.mjs report`; `what` ends with `(due YYYY-MM-DD)`. Archive's `unplaced` then makes the session place each one, as for any change.
5. **The roles are not agent files.** `agents/` holds the capability levels. `DEPS_ROLES` in `lib/dispatch.mjs`: `'deps-residual': { level: 'architecture', schema: 'deps-residual.schema.json' }`. The prompt is `schema/prompts/deps-residual.md`. Dispatch as quick-estimate does (`dispatchFields`, `withPreamble`).
6. **Scope per manager.** `runtimeScope: "dependencies"`: npm reads `dependency_groups` of the osv-scanner JSON (a package with `dev` is dev); pnpm runs `pnpm list --prod --depth Infinity --json` and takes every name in it as runtime; yarn has no reliable production listing for both lock formats, so every yarn package is runtime and `scan` adds the note `scope: yarn reads every package as runtime`. `runtimeScope: "bundle"`: `deps.bundleStats` is `{ "command": "<writes the stats>", "file": "<path>" }`; a package is runtime when the file's text holds `node_modules/<name>/` (format-independent: webpack, Vite and Rollup stats all hold module paths).
7. **The fix kinds.** `refresh`: a transitive package whose fixed version is inside the ranges its parents already allow; the manager's own update reaches it (`npm update <name>`, `pnpm update <name> --depth Infinity`, `yarn up -R <name>`). `bump`: a direct dependency, fixed version in the same major. `override`: a transitive package, fixed version in the same major, not reachable by `refresh`. `major`: the lowest fixed version is in a higher major. `none`: no fixed version. `hold` and `exclude` act here. `refresh`, `bump` and `override` run in the loop; `major` and `none` go to the residual. `refresh` is tried first; a finding that `refresh` did not close becomes `override` in the next round.
8. **"Inside the ranges its parents allow"** is decided by the manager, not by us: `plan` marks every transitive same-major fix `refresh` in its first round, and `override` in a later round when the same finding is still open. No registry metadata is read.
9. **CVSS** is osv-scanner's group `max_severity` (a decimal string, empty when unknown). Empty is `null` and counts as High in runtime scope (D1).
10. **KEV and EPSS.** KEV: one GET of `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`, the set of `vulnerabilities[].cveID`. EPSS: GET `https://api.first.org/data/v1/epss?cve=<id,id,...>` in chunks of 100, `data[].{cve, epss}`. A failure retries once after 2 s; then `enrichment: "missing"` on every finding of that source.
11. **osv-scanner exit codes.** 0 no findings, 1 findings: both are a scan. 128 no packages, 129 OSV API failure, 127 and 130 other errors: a refusal with the log path.
12. **The isolated install never meets provision again.** `deps.mjs isolate` runs after `workspace.mjs provision`; it removes `node_modules` of the root and of each workspace in the worktree (links or real directories) and runs the clean install. The skill never runs `workspace.mjs provision` for a `deps` change after `isolate`. `isolate` writes `.superpowers/sdd/<change>/deps/isolated.json`; `apply` refuses without it.
13. **Settings.** `deps` is one top-level key, an object or null, last in `DEFAULTS` (`settings.spec.mjs:102` changes from `reviewMode` to `deps`). `settings.mjs set` replaces only a whole key, so `deps.mjs settings --set '<json patch>'` merges a patch over the current object (as `recordLevelModels` does for `levelModels`) and commits with `setMessage('deps')`.
14. **The two lock files case** follows the updated D4 step 1: `deps.packageManager`, else `packageManager` of the root `package.json`, else the one lock file. Two lock files with neither: `check` answers `{ ok: false, ask: { question, options: ['npm','pnpm','yarn'] restricted to the lock files present } }`; the skill asks and calls `deps.mjs settings --set '{"packageManager":"<m>"}'`.
15. **The skill count.** `skills.spec.mjs:25` becomes 13; README `## Commands` gets the row after `/adf:quick`.
16. **Metrics.** `schema/metrics.schema.json` `cycle` enum gains `deps`; `lib/metrics.mjs` treats `deps` like quick (`QUICK_ABSENT`, the plan count from `deps.md`'s rulings is null); `window.mjs` keeps `deps` out of the full aggregates and adds `aggregates.deps`; `retro-render.mjs` `CYCLES` gains `['deps', 'Dependency audit']`.

## Review Focus

1. A project whose baseline build already fails: `baseline` stops with the log path, and nothing is updated (Task 4, `baseline refuses a failing build and writes no scan`).
2. An update batch in which one of four updates breaks the tests: bisect isolates exactly that one, the other three are committed, and `package.json` and the lock file equal the committed ones after the run (Task 8, `bisect commits the good updates and sends the bad one to the residual`).
3. A round whose updates bring in a new vulnerable transitive package: `converge` returns `round`, and the next plan holds the new finding (Task 8, `a new finding from an update enters the next round`).
4. The main checkout's `node_modules` after `isolate` and `apply` in a worktree provisioned with links: no entry of main changed (Task 4, `isolate leaves the main checkout's node_modules as it was`).
5. An `exclude` or `accept` entry whose `until` is in the past: the finding is back in the gate, and `check` warns (Task 6, `an expired accept entry puts the finding back`).

---

### Task 1: The `deps` change schema

**Files:**
- Create: `plugins/adf/schema/deps/schema.json`, `plugins/adf/schema/deps/templates/deps.md`, `plugins/adf/schema/deps/instructions/deps.md`
- Modify: `plugins/adf/scripts/lib/schema.mjs:23` (`GATES`), `:83` (a `checkDepsSummary` after `checkQuickSummary`), `:186-190` (`loadSchema`)
- Modify: `plugins/adf/scripts/lib/propose.mjs:73-81` (`RUNNERS`, a `depsGate` like `quickGate`)
- Modify: `plugins/adf/scripts/propose.mjs:30` (usage `[--schema full|quick|deps]`)
- Modify: `plugins/adf/scripts/lib/preflight.mjs:132-133`, `:219-224`
- Modify: `CHANGELOG.md` (add `## [Unreleased]` and `### Added`)
- Test: `plugins/adf/scripts/__tests__/schema.spec.mjs:87-89,101`, `preflight.spec.mjs`

**Interfaces:**
- Produces:
  - `schema/deps/schema.json`: `{ "name": "deps", "version": 1, "description": "The dependency audit cycle: one file, deps.md, holds the goal, the policy in force and, at the end, the summary that deps.mjs report renders. It has no apply, verify or specs.", "artifacts": [{ "id": "deps", "generates": "deps.md", "description": "Goal, policy and closing summary of a dependency audit", "template": "deps.md", "instruction": "deps.md", "gates": [], "requires": [] }] }`.
  - Template `deps.md`: headings `## Goal`, `## Policy`, `## Summary` (empty).
  - Instruction `deps.md`: the session writes `## Goal` (one sentence: audit the dependencies of `<manager>` lock file) and leaves `## Policy` and `## Summary` to `deps.mjs report`.
  - `GATES` gains `'deps-summary'`; `checkDepsSummary(text) -> string[]` (errors): `## Summary` exists and is not empty, and `## Policy` exists and is not empty.
  - `loadSchema('deps')` loads `schema/deps`; the error text becomes `unknown schema "<name>"; known: full, quick, deps`.
  - `RUNNERS['deps-summary'] = (root, change) => depsGate(root, change, checkDepsSummary)`, reading `deps.md`.
  - `preflight`: `if (['quick', 'deps'].includes(schema.name) && ['apply', 'verify', 'review'].includes(phase))` refuses with `` `${change} is a ${schema.name} change; it has no apply, verify or review stage: run /adf:${schema.name === 'deps' ? 'deps-audit' : 'quick'} ${change}` ``. `archiveGate` treats `deps` as quick (`review.md` exists), and names `/adf:deps-audit` in the refusal.

- [ ] **Step 1: Write the failing tests.** In `schema.spec.mjs`: the gates test (`:87-89`) adds `'deps-summary'` next to `'quick-summary'`; `:101` expects `known: full, quick, deps`; a new test `the deps schema loads and has one artifact deps.md with no gate` (`loadSchema('deps').artifacts.map((a) => a.generates)` is `['deps.md']`); a new test `checkDepsSummary refuses an empty Summary or Policy` with three texts (both empty → two errors; Policy only → one; both filled → `[]`). In `preflight.spec.mjs`: `a deps change refuses apply, verify and review and names /adf:deps-audit` (make the change with `propose.mjs create --schema deps` in a `host()` repo, as the quick test of the same file does).
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/schema.spec.mjs plugins/adf/scripts/__tests__/preflight.spec.mjs`. Expected: FAIL (`unknown schema "deps"`).
- [ ] **Step 3: Implement** the Interfaces block. `CHANGELOG.md`: add above `## [0.23.0]`:
  ```markdown
  ## [Unreleased]

  ### Added

  - `/adf:deps-audit`: finds the known vulnerabilities in the dependencies of a web project, fixes what scripts can fix, and asks the developer about the rest. A change of the new schema `deps`.
  ```
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/schema/deps plugins/adf/scripts/lib/schema.mjs plugins/adf/scripts/lib/propose.mjs plugins/adf/scripts/propose.mjs plugins/adf/scripts/lib/preflight.mjs plugins/adf/scripts/__tests__/schema.spec.mjs plugins/adf/scripts/__tests__/preflight.spec.mjs CHANGELOG.md && git commit -m "feat(adf): the deps change schema" && git push`. `check-guide` will pass: no skill exists yet.

### Task 2: The `deps` settings key

**Files:**
- Modify: `plugins/adf/schema/settings.schema.json` (a `deps` property after `reviewMode`, `$defs` for its items)
- Modify: `plugins/adf/scripts/lib/settings.mjs:1-22` (header), `:35-49` (`DEFAULTS`), `:55` (`ONE_LINE` stays top-level; add a nested check), `:64-82` (`settingsErrors`), `:143` (add `recordDeps`)
- Modify: `plugins/adf/skills/init/SKILL.md` (a step 10 after review mode; steps 10–13 become 11–14; the do-not-commit list and the report get `deps`)
- Modify: `docs/guide/concepts/host-files.md` (the key), `docs/guide/getting-started/claude-code.md` (the init step)
- Test: `plugins/adf/scripts/__tests__/settings.spec.mjs:22-25,102`, `flow-migrate.spec.mjs:26-41`, `extensions.spec.mjs:47-48`

**Interfaces:**
- Produces:
  - Schema property `deps`: `"type": ["object", "null"], "additionalProperties": false`, properties:
    - `packageManager`: `["string","null"]`, `enum: ["npm","pnpm","yarn",null]`
    - `buildCommand`: `["string","null"]`, `minLength: 1`
    - `runtimeScope`: `enum: ["dependencies","bundle"]`
    - `bundleStats`: `["object","null"]`, `required: ["command","file"]`, both strings `minLength: 1`
    - `maxRounds`: `integer`, `minimum: 1`
    - `hold`: array of `{ package (string, minLength 1), maxMajor (integer, minimum 0), reason (string, minLength 1) }`, all required
    - `exclude`: array of `{ package, reason, until }`, all required, `until` with `pattern: "^\\d{4}-\\d{2}-\\d{2}$"`
    - `accept`: array of `{ id (string, minLength 1), reason, until }`, all required, same `until`
    - The description's first sentence: "How /adf:deps-audit audits and fixes the project's dependencies: the package manager, the build command, what counts as runtime, the round limit, and the packages and advisories it leaves alone." It goes on: null until `/adf:init` or `/adf:deps-audit` records it; tests run with `wholeSuiteCommand`; every `exclude` and `accept` entry has a reason and an end date, and after that date the finding counts again; set a field with `deps.mjs settings --set '<json>'`.
  - `DEFAULTS.deps = null` (last key). `export const DEPS_DEFAULTS = Object.freeze({ packageManager: null, buildCommand: null, runtimeScope: 'dependencies', bundleStats: null, maxRounds: 3, hold: [], exclude: [], accept: [] })`.
  - `settingsErrors`: when `value.deps` is an object, `buildCommand` and `bundleStats.command` must be one line (`$.deps.buildCommand: must be one line`), `bundleStats.file` must be inside the project (`$.deps.bundleStats.file: "<p>" is not a path inside the project`).
  - `export const depsOf = (settings) => ({ ...DEPS_DEFAULTS, ...(settings.deps ?? {}) })`.
  - `export const recordDeps = (root, patch) => setSetting(root, 'deps', { ...depsOf(readSettings(root)), ...patch })`.
  - Init step 10 (the template is step 9, review mode): `settings.mjs get --key deps`; when `value` is null, read `package.json` `scripts.build`, propose `{"buildCommand": "<npm|pnpm|yarn> run build", "runtimeScope": "<dependencies, or bundle when a vite or webpack config exists>"}` in one question; record with `node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" settings --set '<json>'` with no `--commit` (Task 3 makes the CLI; the step text names it now). When the developer gives no answer, record nothing. The report gets one line `Dependency audit: <runtimeScope>, build <buildCommand>`.

- [ ] **Step 1: Write the failing tests.** `settings.spec.mjs`: `:102` becomes `assert.equal(KEYS.at(-1), 'deps')`; new test `deps is null by default and takes the documented object`: `readSettings(tmp()).deps` is null; `setSetting(root, 'deps', { runtimeScope: 'bundle', bundleStats: { command: 'npm run stats', file: 'dist/stats.json' } }).value.runtimeScope` is `'bundle'`; `{ maxRounds: 0 }` throws `/maxRounds/`; `{ exclude: [{ package: 'a', reason: 'r', until: '2027-3-1' }] }` throws `/until/`; `{ buildCommand: 'a\nb' }` throws `/deps.buildCommand: must be one line/`; `{ bundleStats: { command: 'x', file: '../out.json' } }` throws `/not a path inside the project/`; `recordDeps(root, { packageManager: 'pnpm' })` keeps an existing `buildCommand`; `depsOf(DEFAULTS).maxRounds` is 3. `flow-migrate.spec.mjs:40`: the literal object gains `deps: null` after `reviewMode: null`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/settings.spec.mjs plugins/adf/scripts/__tests__/flow-migrate.spec.mjs plugins/adf/scripts/__tests__/extensions.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block, the init step and the two guide pages. In `CHANGELOG.md` `### Added`: `- The settings key \`deps\`, which \`/adf:init\` asks for: the package manager, the build command, the runtime scope, the round limit, and the packages and advisories the audit leaves alone, each with an end date.`
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/schema/settings.schema.json plugins/adf/scripts/lib/settings.mjs plugins/adf/skills/init/SKILL.md docs/guide/concepts/host-files.md docs/guide/getting-started/claude-code.md plugins/adf/scripts/__tests__/settings.spec.mjs plugins/adf/scripts/__tests__/flow-migrate.spec.mjs CHANGELOG.md && git commit -m "feat(adf): the deps settings key and its init question" && git push`.

### Task 3: The package manager, versions and `deps.mjs check`

**Files:**
- Create: `plugins/adf/scripts/lib/deps/manager.mjs`, `plugins/adf/scripts/lib/deps/semver.mjs`, `plugins/adf/scripts/lib/deps/check.mjs`, `plugins/adf/scripts/deps.mjs`
- Test: `plugins/adf/scripts/__tests__/deps-manager.spec.mjs`, `deps-semver.spec.mjs`, `deps-check.spec.mjs`

**Interfaces:**
- Produces:
  - `lib/deps/manager.mjs`:
    ```js
    export const LOCKFILES = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }
    // { manager, source: 'settings'|'corepack'|'lockfile', stale: string[] } or { ask: { question, options } } or { refusal }
    export function chooseManager(root, settingsManager)
    export const COMMANDS = {
      npm:  { ci: 'npm ci', install: 'npm install', refresh: (n) => `npm update ${n}`, set: (n, v) => `npm install ${n}@^${v}`, prodList: null },
      pnpm: { ci: 'pnpm install --frozen-lockfile', install: 'pnpm install', refresh: (n) => `pnpm update ${n} --depth Infinity`, set: (n, v) => `pnpm add ${n}@^${v}`, prodList: 'pnpm list --prod --depth Infinity --json' },
      yarn: { ci: 'yarn install --immutable', install: 'yarn install', refresh: (n) => `yarn up -R ${n}`, set: (n, v) => `yarn add ${n}@^${v}`, prodList: null }
    }
    // the field that holds overrides in package.json, and the path inside it
    export const OVERRIDE_FIELD = { npm: ['overrides'], pnpm: ['pnpm', 'overrides'], yarn: ['resolutions'] }
    ```
    `chooseManager` order (Ruling 14): settings; `packageManager` of `package.json` (the part before `@`, one of the three, else a refusal `packageManager "<v>" is not npm, pnpm or yarn`); the lock files present at the root: one → that manager; none → refusal `no lock file at the root: run the package manager's install once and commit the lock file`; more than one → `ask`. `stale` lists the lock files of the other managers.
  - `lib/deps/semver.mjs`: `parse(v) -> { major, minor, patch, pre: string[] } | null` (a leading `v` allowed; build metadata dropped); `compare(a, b) -> -1|0|1` (semver 2.0 precedence, a pre-release lower than its release); `kindOf(from, to) -> 'patch'|'minor'|'major'` (`major` when `to.major > from.major`, and when `from.major === 0` a minor step is `major`); `lowestFixed(installed, events) -> string | null`: `events` are the OSV `ranges[].events` of one range (`introduced`, `fixed`, `last_affected`); the result is the lowest `fixed` above `installed` in the range that contains `installed`, else null.
  - `lib/deps/check.mjs`: `check(root, { settings, which, exists }) -> { ok, manager, source, stale, tools: { osvScanner }, missing: [{ key, proposal }], expired: [{ kind, key, until }], ask? , refusal? }`. `which(cmd) -> path|null` is injected (default: `spawnSync('command', ['-v', cmd], { shell: true })`). Missing `osv-scanner` is a refusal whose text gives `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest` and `brew install osv-scanner`. A missing `wholeSuiteCommand` or `deps.buildCommand` is in `missing`, with the proposal from `package.json` `scripts.test` / `scripts.build` and the manager (`<m> run build`; `npm test` for npm's test). `expired` lists `exclude` and `accept` entries whose `until` is before today (injected `today`).
  - `scripts/deps.mjs`: commands `check`, `settings --set <json>`, and later tasks add the rest. Options `--change`, `--root`, `--round`, `--file`, `--set`, `--rulings`, `--commit`. `settings` calls `recordDeps` and, with `--commit`, `commitPaths(root, { only: [SETTINGS_FILE], message: setMessage('deps') })`.

- [ ] **Step 1: Write the failing tests.**
  - `deps-semver.spec.mjs`: `compare('1.2.3', '1.10.0')` is -1; `compare('1.0.0-rc.1', '1.0.0')` is -1; `compare('v2.0.0', '2.0.0')` is 0; `kindOf('1.2.3','1.2.9')` patch, `('1.2.3','1.4.0')` minor, `('1.2.3','2.0.1')` major, `('0.3.1','0.4.0')` major; `lowestFixed('4.17.15', [{introduced:'0'},{fixed:'4.17.21'}])` is `'4.17.21'`; with two ranges in one list `[{introduced:'0'},{fixed:'1.2.6'},{introduced:'1.3.0'},{fixed:'1.3.2'}]`, `lowestFixed('1.3.0', …)` is `'1.3.2'` and `lowestFixed('1.2.0', …)` is `'1.2.6'`; `[{introduced:'0'},{last_affected:'2.0.0'}]` gives null.
  - `deps-manager.spec.mjs`: a temp dir with only `pnpm-lock.yaml` → `pnpm`, source `lockfile`; `package.json` `"packageManager": "yarn@4.1.0"` with both `yarn.lock` and `package-lock.json` → `yarn`, source `corepack`, `stale: ['package-lock.json']`; both lock files and no field → `ask.options` `['npm','yarn']`; settings `npm` wins over corepack `yarn`; no lock file → refusal.
  - `deps-check.spec.mjs`: `which` returns null for `osv-scanner` → `ok: false` and the refusal names `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest`; settings with no `wholeSuiteCommand` and `package.json` `scripts.test: "vitest run"` → `missing` holds `{ key: 'wholeSuiteCommand', proposal: 'npm test' }`; an `accept` entry with `until: '2026-01-01'` and `today: '2026-12-14'` → `expired` holds it. The CLI: `run(['settings','--set','{"maxRounds":2}','--root',root])` writes `deps.maxRounds` 2 and keeps the other fields.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-*.spec.mjs`. Expected: FAIL (modules not found).
- [ ] **Step 3: Implement** the three modules and the CLI's `check` and `settings`. `semver.mjs` core:
  ```js
  export function parse(v) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim())
    return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] } : null
  }
  const cmpId = (a, b) => {
    const na = /^\d+$/.test(a), nb = /^\d+$/.test(b)
    if (na && nb) return Math.sign(+a - +b)
    if (na !== nb) return na ? -1 : 1
    return a < b ? -1 : a > b ? 1 : 0
  }
  export function compare(a, b) {
    const x = parse(a), y = parse(b)
    for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return Math.sign(x[k] - y[k])
    if (!x.pre.length || !y.pre.length) return x.pre.length ? -1 : y.pre.length ? 1 : 0
    for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
      if (x.pre[i] === undefined) return -1
      if (y.pre[i] === undefined) return 1
      const c = cmpId(x.pre[i], y.pre[i]); if (c) return c
    }
    return 0
  }
  export function lowestFixed(installed, events) {
    let start = null
    for (const e of events) {
      if (e.introduced !== undefined) start = e.introduced
      const end = e.fixed ?? e.last_affected
      if (end === undefined || start === null) continue
      const inside = (start === '0' || compare(installed, start) >= 0) && compare(installed, end) < (e.fixed ? 0 : 1)
      if (inside) return e.fixed ?? null
      start = null
    }
    return null
  }
  ```
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/deps plugins/adf/scripts/deps.mjs plugins/adf/scripts/__tests__/deps-*.spec.mjs && git commit -m "feat(adf): deps.mjs check chooses the package manager and checks the tools and settings" && git push`.

### Task 4: Commands with logs, `isolate` and `baseline`

**Files:**
- Create: `plugins/adf/scripts/lib/deps/exec.mjs`, `plugins/adf/scripts/lib/deps/isolate.mjs`
- Modify: `plugins/adf/scripts/deps.mjs` (commands `isolate`, `baseline`, `tests`)
- Modify: `plugins/adf-english-check/scripts/lib/english.mjs:229` (`CORE_COMMIT_SCRIPTS` gains `deps.mjs`), its `plugin.json` version (patch bump), `.claude-plugin/marketplace.json`
- Test: `plugins/adf/scripts/__tests__/deps-exec.spec.mjs`, `deps-isolate.spec.mjs`

**Interfaces:**
- Consumes: `COMMANDS`, `chooseManager` (Task 3); `depsOf`, `readSettings` (Task 2); `sddDir` (`lib/dispatch.mjs:403`).
- Produces:
  - `lib/deps/exec.mjs`:
    ```js
    export const depsSdd = (root, change) => join(sddDir(root, change), 'deps')
    export const recordsDir = (root, change) => join(root, CHANGES_DIR, change, 'deps')
    export const logsDir = (root, change) => join(recordsDir(root, change), 'logs')
    export const defaultRunner = (command, { cwd }) => spawnSync(command, { cwd, shell: true, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
    // Runs one command, writes its full output to logsDir/<name>.log, returns the step record.
    export function step(root, change, name, command, { cwd = root, runner = defaultRunner } = {})
      // -> { name, command, status, log: '<path relative to root>', tail: string[] } ; tail = last 40 lines when status !== 0, else []
    export function writeRecord(root, change, file, value)   // JSON, two spaces, final newline, under recordsDir
    export function readRecord(root, change, file)           // null when absent
    ```
  - `lib/deps/isolate.mjs`: `isolate(root, change, { runner }) -> { ok, removed: string[], install: step }`: finds `node_modules` at the root and at each workspace directory (from `package.json` `workspaces`, array or `{ packages }`, glob `*` one segment), removes each with `rmSync(path, { recursive: true, force: true })` after `lstatSync` (a link is unlinked, never followed), runs `COMMANDS[m].ci`, writes `.superpowers/sdd/<change>/deps/isolated.json` `{ at, manager, status }`. A failed install is `ok: false` with the step.
  - `deps.mjs baseline --change <c> --root <wt>`: `buildCommand` then `wholeSuiteCommand` through `step`; writes `adf/changes/<c>/deps/baseline.json` `{ commit, build: step, tests: step }`; `ok` false when either failed, with `report: "the project fails before any update: <name> exit <n>, log <path>; fix the project first"`. Refuses without `isolated.json`.
  - `deps.mjs tests --change <c> --root <wt>`: build and suite at HEAD; writes `.superpowers/sdd/<c>/deps/tests.json` `{ command: '<build> && <suite>', commit, status, output }` (`status` is the first non-zero, else 0; `output` the tail) for `review-state` (Task 10).

- [ ] **Step 1: Write the failing tests.**
  - `deps-exec.spec.mjs`: `step` with a stub runner returning status 2 and 100 lines writes the full text to `adf/changes/c/deps/logs/build.log` and returns 40 lines of tail; status 0 → `tail: []`.
  - `deps-isolate.spec.mjs`: `isolate leaves the main checkout's node_modules as it was`: a `host()` repo with `package.json` (`workspaces: ['packages/*']`), main `node_modules/pkg-a/index.js` and `packages/w/node_modules/pkg-b/index.js`; in the change worktree make `node_modules` a link to main's and `packages/w/node_modules/pkg-b` a link to main's entry (as `adf-npm-workspaces` does); run `isolate` with a stub runner that records the command and creates `node_modules/.installed`; assert main's two files still exist with the same content, the worktree's `node_modules` is a real directory holding `.installed`, the runner got `npm ci` with `cwd` the worktree, and `isolated.json` exists. `baseline refuses a failing build and writes no scan`: stub runner status 1 for the build → `ok: false`, report names the log, no `scan-r1.json` exists, the suite command never ran. `baseline refuses without isolate`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-exec.spec.mjs plugins/adf/scripts/__tests__/deps-isolate.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add `'deps.mjs'` to `CORE_COMMIT_SCRIPTS` (it commits from Task 8 on; `flow-regression.spec.mjs:365-379` reads it). Bump `adf-english-check` patch, its marketplace entry, run `node scripts/manifests.mjs`. `CHANGELOG.md` `### Changed`: `- \`adf-english-check\` knows \`deps.mjs\` as a core script that commits.`
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/deps plugins/adf/scripts/deps.mjs plugins/adf/scripts/__tests__/deps-exec.spec.mjs plugins/adf/scripts/__tests__/deps-isolate.spec.mjs plugins/adf-english-check .claude-plugin/marketplace.json CHANGELOG.md && git commit -m "feat(adf): deps.mjs isolates the worktree install and proves the baseline, every command logged" && git push`.

### Task 5: The logs line in `.gitignore`, also on `/adf:update`

**Files:**
- Modify: `plugins/adf/scripts/lib/host-files.mjs:22` (`IGNORED`)
- Modify: `plugins/adf/scripts/lib/update.mjs:604-612` (`applyUpdate`), `:18` (import `ignoreLocalDirs`)
- Modify: `plugins/adf/skills/update/SKILL.md` (the apply step names the `.gitignore` line in its report), `docs/guide/concepts/host-files.md`, `docs/guide/update.md`
- Test: `plugins/adf/scripts/__tests__/registry.spec.mjs:319`, `update-apply.spec.mjs`

**Interfaces:**
- Consumes: `logsDir` (Task 4).
- Produces:
  - `IGNORED = [\`${WORKTREES_DIR}/\`, '.superpowers/', 'docs/superpowers/', '.adf/*', 'adf/changes/*/deps/logs/']`.
  - `applyUpdate`: after the writes loop, `const ignore = ignoreLocalDirs(worktree)`; when `ignore.added.length > 0`, push `'.gitignore'` into `written` (before the record is written, so `commitUpdate` stages it too), and return `gitignore: ignore.added` in the result.

- [ ] **Step 1: Write the failing tests.** `registry.spec.mjs:319`: the expected list gains `'adf/changes/*/deps/logs/'` after `'.adf/*'`. A new `registry.spec.mjs` test `the deps logs line ignores a log and no record`: after `ignoreLocalDirs(root)`, `git check-ignore -q adf/changes/x/deps/logs/r1-scan.log` succeeds and `git check-ignore -q adf/changes/x/deps/scan-r1.json` fails; a second call adds nothing. `update-apply.spec.mjs`: `apply adds the missing ignore lines and commits .gitignore` (mirror an existing apply test: a host whose `.gitignore` lacks the line; after `applyUpdate`, `result.gitignore` holds it, `written` includes `.gitignore`, and the update commit's tree has the line); `apply leaves .gitignore alone when every line is present` (`written` has no `.gitignore`).
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/registry.spec.mjs plugins/adf/scripts/__tests__/update-apply.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block, the skill line and the two guide pages. `CHANGELOG.md` `### Changed`: `- \`/adf:update\` adds the \`.gitignore\` lines the flow needs and that the project lacks, as \`/adf:init\` does. This release adds \`adf/changes/*/deps/logs/\`.`
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/host-files.mjs plugins/adf/scripts/lib/update.mjs plugins/adf/skills/update/SKILL.md docs/guide plugins/adf/scripts/__tests__/registry.spec.mjs plugins/adf/scripts/__tests__/update-apply.spec.mjs CHANGELOG.md && git commit -m "feat(adf): ignore the deps logs, and /adf:update adds the missing ignore lines" && git push`.

### Task 6: `deps.mjs scan`

**Files:**
- Create: `plugins/adf/scripts/lib/deps/scan.mjs`, `plugins/adf/scripts/lib/deps/enrich.mjs`, `plugins/adf/schema/deps/scan.schema.json`
- Create: fixtures `plugins/adf/scripts/__tests__/fixtures/deps/osv-npm.json`, `osv-clean.json`, `kev.json`, `epss.json`, `pnpm-prod.json`, `stats.json`
- Modify: `plugins/adf/scripts/deps.mjs` (command `scan --round <n>`)
- Test: `plugins/adf/scripts/__tests__/deps-scan.spec.mjs`

**Interfaces:**
- Consumes: `step`, `writeRecord`, `depsSdd` (Task 4); `chooseManager`, `COMMANDS`, `LOCKFILES` (Task 3); `depsOf` (Task 2).
- Produces:
  - `enrich.mjs`: `async function kevSet(fetcher)`, `async function epssMap(cves, fetcher)` (chunks of 100), each `{ ok, value }`, one retry after 2 s (the delay injected, 0 in tests). URLs of Ruling 10. `fetcher` defaults to `globalThis.fetch` with `AbortSignal.timeout(30000)`.
  - `scan.mjs`:
    - `parseOsv(json) -> Finding[]`, one per package and group: `{ key: '<name>@<version>#<group id>', package, version, ecosystem, ids: group.ids, cves: aliases that start with CVE-, mal: any id starting MAL-, cvss: max_severity === '' ? null : Number(max_severity), devGroup: dependency_groups includes 'dev', affected: the OSV ranges of the package (from the vulnerability objects, `affected[]` whose `package.name` equals the name) }`.
    - `classify(f, { scope, kev, epss, rules, today }) -> { scope, kev, epss, gate: boolean, class, priority, rule? }`. Class names: `kev`, `malicious`, `runtime-high` (cvss ≥ 7 or null in runtime), `runtime-medium` (4–6.9), `runtime-low` (< 4), `dev`. `gate` is true for `kev`, `malicious`, `runtime-high`. `priority`: an integer sort key, KEV 0, malicious 1, then EPSS ≥ 0.1 2, then by CVSS descending (3 + (10 − cvss)). `rules`: an `exclude` entry for the package or an `accept` entry for any id, with `until` ≥ today, sets `rule: { kind, reason, until }` and `gate: false`; an expired one is ignored and listed in the record's `expired`.
    - `runtimeSet(root, { manager, mode, bundleStats, runner })` per Ruling 6: a `Set` of names, or `null` meaning "every package is runtime" (yarn) with the note.
    - `scan(root, change, round, { runner, fetcher, today }) -> record`: runs `osv-scanner scan source --lockfile=<lock> --format json` through `step` (name `r<n>-scan`), maps the exit code by Ruling 11, writes `scan-r<n>.json`: `{ round, manager, lockfile, at, enrichment: { kev: 'ok'|'missing', epss: 'ok'|'missing' }, notes, expired, stale, findings: [...] }`, sorted by `priority`, then `key`. The record is checked against `scan.schema.json` before it is written.
- [ ] **Step 1: Write the failing tests** (`deps-scan.spec.mjs`, stub runner returning the fixture text and exit 1, stub fetcher keyed by URL):
  - `osv-npm.json` holds three packages: `minimist@1.2.0` with a group of `GHSA-xvch-5gv4-984h` (alias `CVE-2021-44906`, `max_severity` `"9.8"`, fixed `1.2.6`), runtime; `pkg-a@1.0.0` with `MAL-2025-1` and `dependency_groups: ["dev"]`; `pkg-b@2.1.0` with a group of `max_severity` `"5.3"`, dev. `kev.json` holds `CVE-2021-44906`.
  - `scan classifies KEV, malicious, runtime and dev`: `minimist` class `kev`, gate true, priority 0; `pkg-a` class `malicious`, gate true; `pkg-b` class `dev`, gate false.
  - `an empty max_severity in runtime counts as high`.
  - `an expired accept entry puts the finding back`: `accept` for the GHSA id with `until` 2026-01-01, today 2026-12-14 → gate true, `expired` lists it; with `until` 2027-01-01 → gate false, `rule.kind` `accept`.
  - `KEV unreachable twice marks enrichment missing and still scans`: the fetcher throws for the KEV URL → `enrichment.kev` `missing`, `minimist` class `runtime-high`, the run is ok.
  - `osv-scanner exit 129 is a refusal with the log path`.
  - `bundle scope reads node_modules paths from the stats file`: `stats.json` text holds `node_modules/minimist/index.js` only → `pkg-b` (not dev-grouped in this variant) is `dev`, `minimist` runtime.
  - `pnpm scope runs the production listing` (stub returns `pnpm-prod.json`); `yarn reads every package as runtime and says so`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-scan.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block. `scan.schema.json` describes the record above with `additionalProperties: false` on the record and on each finding.
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/deps plugins/adf/schema/deps/scan.schema.json plugins/adf/scripts/deps.mjs plugins/adf/scripts/__tests__/deps-scan.spec.mjs plugins/adf/scripts/__tests__/fixtures/deps && git commit -m "feat(adf): deps.mjs scan classifies each finding by KEV, malware, scope and CVSS" && git push`.

### Task 7: `deps.mjs plan`

**Files:**
- Create: `plugins/adf/scripts/lib/deps/plan.mjs`, `plugins/adf/schema/deps/plan.schema.json`
- Modify: `plugins/adf/scripts/deps.mjs` (command `plan --round <n>`)
- Test: `plugins/adf/scripts/__tests__/deps-plan.spec.mjs`

**Interfaces:**
- Consumes: `lowestFixed`, `kindOf`, `compare` (Task 3); `scan-r<n>.json` (Task 6); `readRecord`, `writeRecord` (Task 4).
- Produces:
  - `planFindings(scan, { pkg, hold, previous }) -> Entry[]`, `pkg` the root `package.json` object, `previous` the plan of round n−1 or null. For each finding with `gate` true, or with a `patch`/`minor` fix available (D1: Medium, Low and dev close when cheap):
    - `target`: the highest `lowestFixed` over its ids' ranges (every id of the group must be fixed), or null.
    - `direct`: the package is a key of `dependencies`, `devDependencies` or `optionalDependencies`.
    - `kind` per Ruling 7 and 8: `none` when target is null; `major` when `kindOf(version, target) === 'major'`; `bump` when direct; `refresh` when transitive and `previous` has no `refresh` entry for the same `key`; else `override`.
    - `hold`: a `hold` entry for the package with `maxMajor` < target major makes `kind` `major` and adds `held: reason`.
    - `exclude` and `accept` findings (`rule` set) are left out of the plan.
    - Entry: `{ key, package, version, target, kind, direct, class, gate, held? }`.
  - `plan-r<n>.json`: `{ round, entries, loop: entries whose kind is refresh|bump|override, residual: entries whose kind is major|none }`. Two findings of the same package merge into one entry with the highest target.
- [ ] **Step 1: Write the failing tests:** `a direct same-major fix is a bump`; `a transitive fix is refresh first and override in the next round` (call twice, the second with the first plan as `previous` and the same finding); `a higher major is major and goes to the residual`; `no fixed version is none`; `hold caps the major` (hold `minimist` `maxMajor: 1`, target `2.0.0` → `major`, `held`); `an excluded finding is not planned`; `two advisories of one package plan the higher target`; `a dev Medium with a patch fix is planned, with no patch fix it is not`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-plan.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block and `plan.schema.json`.
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/deps/plan.mjs plugins/adf/schema/deps/plan.schema.json plugins/adf/scripts/deps.mjs plugins/adf/scripts/__tests__/deps-plan.spec.mjs && git commit -m "feat(adf): deps.mjs plan picks the fix of each finding: refresh, bump, override, major or none" && git push`.

### Task 8: `deps.mjs apply` and `converge`

**Files:**
- Create: `plugins/adf/scripts/lib/deps/apply.mjs`, `plugins/adf/scripts/lib/deps/converge.mjs`
- Modify: `plugins/adf/scripts/deps.mjs` (commands `apply --round <n>`, `converge --round <n>`)
- Test: `plugins/adf/scripts/__tests__/deps-apply.spec.mjs`

**Interfaces:**
- Consumes: `step`, `writeRecord` (Task 4); `COMMANDS`, `OVERRIDE_FIELD` (Task 3); `plan-r<n>.json` (Task 7); `commitPaths` (`lib/commit.mjs`); `scan` (Task 6).
- Produces:
  - `applyBatch(root, change, round, entries, { runner }) -> { ok, steps, good: key[], bad: [{ key, log }] }`:
    1. `snapshot = { pkg: read package.json, lock: read lock file }`.
    2. For each entry: `refresh` → `COMMANDS[m].refresh(name)`; `bump` → `COMMANDS[m].set(name, target)`; `override` → write `target` into `OVERRIDE_FIELD[m]` of `package.json`. When the batch holds an override, run `COMMANDS[m].install` once after the loop (`ci` refuses a manifest that differs from the lock file).
    3. Build, then the whole suite, through `step`.
    4. Pass → `good` is every key. Fail → restore `snapshot` (write both files back), reinstall with `ci`, then `bisect`.
  - `bisect(entries, tryBatch) -> { good, bad }`: `tryBatch(list) -> boolean` applies, runs and restores on failure. Halve the list; a passing half is kept applied and its keys are good; a failing half of one entry is bad; a failing half of more is halved again. The order is the plan order. A pass of the whole list never calls bisect.
    ```js
    export function bisect(entries, tryBatch) {
      const good = [], bad = []
      const walk = (list) => {
        if (list.length === 0) return
        if (tryBatch(list)) { good.push(...list); return }
        if (list.length === 1) { bad.push(list[0]); return }
        const mid = Math.ceil(list.length / 2)
        walk(list.slice(0, mid)); walk(list.slice(mid))
      }
      walk(entries)
      return { good, bad }
    }
    ```
    `tryBatch` applies on top of what is already good, so the final tree holds exactly `good`.
  - After apply: one commit of `package.json`, the lock file and `adf/changes/<c>/deps/apply-r<n>.json` with `fix(deps): update <k> packages for <ids...>` (ids cut at 5, then `and <n> more`). No commit when `good` is empty. `apply-r<n>.json`: `{ round, steps, good, bad, commit }`.
  - `converge(root, change, round, { maxRounds }) -> { next: 'round'|'residual'|'done', open, closed, introduced }`: reads `scan-r<n>.json` (before) and `scan-r<n+1>.json` (after, made by `scan --round <n+1>`). `closed`: gate keys of before not in after; `introduced`: keys of after not in before; `open`: gate keys of after. `done` when `open` is empty and no plan of any round holds a residual entry; `residual` when `closed` is empty or `round + 1 > maxRounds`; else `round`.
- [ ] **Step 1: Write the failing tests** (`deps-apply.spec.mjs`, a `host()` repo with `package.json` and `package-lock.json` committed in the worktree, `isolated.json` present, a stub runner that edits `package.json` to simulate the manager and fails the suite when a named package is at its target):
  - `bisect commits the good updates and sends the bad one to the residual`: four `bump` entries, the suite fails when `pkg-c` is updated → `good` three keys, `bad` `[pkg-c]`, one commit, `git show HEAD:package.json` holds the three new versions and the old `pkg-c`, the working tree is clean.
  - `bisect` alone: `tryBatch` failing for any list with `x` → `bad: ['x']`, `good` the rest, and the number of `tryBatch` calls is at most `2 * entries.length`.
  - `a failing batch restores package.json and the lock file` (all bad → no commit, files equal the snapshot).
  - `an override writes the field of the manager`: npm `overrides`, pnpm `pnpm.overrides`, yarn `resolutions`.
  - `converge`: gate open and one closed → `round`; none closed → `residual`; open empty and no residual → `done`; round 3 of 3 → `residual`; `a new finding from an update enters the next round`: after-scan holds a new gate key → `introduced` lists it and `next` is `round`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-apply.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block.
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/deps plugins/adf/scripts/deps.mjs plugins/adf/scripts/__tests__/deps-apply.spec.mjs && git commit -m "feat(adf): deps.mjs apply updates in one batch, bisects a failure, and converge decides the next round" && git push`.

### Task 9: The residual, the rulings and their execution

**Files:**
- Create: `plugins/adf/scripts/lib/deps/residual.mjs`, `plugins/adf/schema/deps-residual.schema.json`, `plugins/adf/schema/prompts/deps-residual.md`
- Modify: `plugins/adf/scripts/lib/dispatch.mjs:101-114` (`DEPS_ROLES` after `QUICK_ROLES`)
- Modify: `plugins/adf/scripts/deps.mjs` (commands `residual-input`, `residual-check --file`, `decide --file`, `apply --rulings`)
- Test: `plugins/adf/scripts/__tests__/deps-residual.spec.mjs`

**Interfaces:**
- Consumes: the plans and `apply-r<n>.json` (`bad`); `dispatchFields`, `withPreamble`, `renderSkeleton` (as `lib/quick.mjs:112-138`); `parseReply`, `validateJson`, `readSchema`.
- Produces:
  - `DEPS_ROLES = { 'deps-residual': { level: 'architecture', schema: 'deps-residual.schema.json' } }`.
  - `residualItems(root, change) -> Item[]`: every `major` and `none` entry of the last plan, plus every `bad` key of any apply round still open in the last scan. Item: `{ key, package, version, target, kind, why: 'major'|'none'|'broke-tests', log?, ids, class, advisory: summary + details of the first id (cut at 2000 chars), imports: [{ file, line }] }`. `imports` is a `git grep -n -E "(from ['\"]<name>['\"/]|require\\(['\"]<name>['\"/])"` in the worktree, cut at 30.
  - `residual-input` writes `.superpowers/sdd/<c>/deps/residual-input.md` (the prompt, `## Items` as JSON, `## Reply schema`) and returns `{ ok, file, name: 'deps-residual', ...agent.fields, replyFile, items: n }`. No items → `{ ok: true, empty: true, next: 'review-context' }`.
  - `deps-residual.schema.json`: `{ items: [{ key, reachable: 'yes'|'no'|'unknown', reachableWhy, breaking: [{ change, files: [path] }], options: [{ kind: 'major'|'override'|'patch'|'fork'|'replace'|'not_affected'|'debt', what, effort: 'small'|'large' }], recommend: <one of the option kinds>, justification? }] }`, `justification` required by an `allOf`/`if`/`then` when an option is `not_affected`, enum of the OpenVEX justifications: `component_not_present`, `vulnerable_code_not_present`, `vulnerable_code_not_in_execute_path`, `vulnerable_code_cannot_be_controlled_by_adversary`, `inline_mitigations_already_exist`.
  - `residual-check` validates, then checks that the keys equal the input's keys, that `recommend` is one of the item's `options`, that a `major` option with `effort: 'large'` is never `recommend` (it is a rebuild: D4 step 10), and writes `adf/changes/<c>/deps/residual.json`. Failure → `{ ok: false, errors, next: 'retry once with the errors; after a second refusal run decide with no recommendation' }`.
  - `decide --file <json>`: `{ rulings: [{ key, kind, note }] }`, every residual key once, `kind` from the item's options (or any kind when `residual.json` is absent); writes `decisions.json`.
  - `apply --rulings`: for `major`: `COMMANDS[m].set(name, target)`; for `override`: the override field; then install, build, suite, commit `fix(deps): apply the rulings for <ids>`. `patch`, `fork`, `replace` need the session's code first: the skill commits that code with `commit.mjs`, then runs `apply --rulings`, which only builds, tests and records. `not_affected` and `debt` change no file. Writes `apply-rulings.json` like `apply-r<n>.json`.
  - Prompt `schema/prompts/deps-residual.md`: placeholders `{{name}} {{level}} {{change}} {{inputFile}} {{replyFile}} {{schema}}`; says what to judge per item (reachability from `imports` and the advisory, the breaking changes between `version` and `target` from the package's changelog or release notes, the options and their effort); read-only; one JSON object to `{{replyFile}}`. No MUST/NEVER sentence that another surface states.
- [ ] **Step 1: Write the failing tests:** `residual-input lists the major, the none and the broken items with their import sites` (a `host()` worktree with `src/a.js` importing `minimist`); `residual-check refuses a recommend that is not an option`; `residual-check refuses a large major as the recommendation`; `residual-check refuses not_affected without a justification`; `decide refuses a missing key and records every ruling`; `apply --rulings updates a major ruling and commits`; `no residual answers empty and names the next step`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-residual.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block.
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/deps/residual.mjs plugins/adf/schema/deps-residual.schema.json plugins/adf/schema/prompts/deps-residual.md plugins/adf/scripts/lib/dispatch.mjs plugins/adf/scripts/deps.mjs plugins/adf/scripts/__tests__/deps-residual.spec.mjs && git commit -m "feat(adf): the deps residual: one agent judges, the developer rules, deps.mjs applies the rulings" && git push`.

### Task 10: The review round of a `deps` change

**Files:**
- Modify: `plugins/adf/scripts/lib/review-state.mjs:56-58,237,684-744` (one-round cycles and their tests record)
- Modify: `plugins/adf/scripts/lib/review.mjs:264-273` (`planTouch`), `prepareInput`/`buildPayload` (`:346-398`, an optional `context` section)
- Create: `plugins/adf/scripts/lib/deps/context.mjs`
- Modify: `plugins/adf/scripts/deps.mjs` (command `review-context`)
- Test: `plugins/adf/scripts/__tests__/review-state.spec.mjs`, `review.spec.mjs`, `deps-context.spec.mjs`

**Interfaces:**
- Produces:
  - `review-state.mjs`: `const oneRoundCycle = (root, change) => { const n = schemaOf(root, change).name; return ['quick', 'deps'].includes(n) ? n : null }`. Every `isQuick` use becomes `oneRoundCycle(...) !== null`; the round-2 refusal text for deps is `a dependency audit has one review round; take the rest to /adf:propose`. The tests record: quick → `quick/tests.json`; deps → `deps/tests.json` (Task 4), and the refusal names `deps.mjs tests --change <c>`. The assembled record's reviewer line keeps the quick wording with `dependency audit` in place of `quick task`, and `:810`'s regex accepts both.
  - `review.mjs planTouch`: a `deps` change has no plan of files; it counts every changed file as planned and returns the same shape as for quick, with `deps.md` as the plan file.
  - `context.mjs` `reviewContext(root, change) -> text`: `## Dependency changes` (each updated package `from → to`, kind, from the `good` lists and `apply-rulings.json`), `## Not planned` (packages whose version changed in the lock file between the base and HEAD and that no entry names; for npm, read `packages` of both `package-lock.json` versions; for pnpm and yarn, the lines of the lock diff that name a version, as text), `## What to check` (behaviour changes with no test, incomplete edits of a major update, unplanned changes). `deps.mjs review-context` writes it to `.superpowers/sdd/<c>/deps/review-context.md`.
  - `prepareInput` reads that file for a `deps` change and appends it to the payload under `## Dependency audit context`, after the diff.
- [ ] **Step 1: Write the failing tests:** `review-state.spec.mjs`: `a deps change has one round`; `a deps fix needs deps/tests.json at HEAD`. `review.spec.mjs`: `the review payload of a deps change carries the dependency context`. `deps-context.spec.mjs`: `a lock change that no plan names is listed as not planned` (two `package-lock.json` versions committed in a `host()` repo).
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/review-state.spec.mjs plugins/adf/scripts/__tests__/review.spec.mjs plugins/adf/scripts/__tests__/deps-context.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block.
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/review-state.mjs plugins/adf/scripts/lib/review.mjs plugins/adf/scripts/lib/deps/context.mjs plugins/adf/scripts/deps.mjs plugins/adf/scripts/__tests__/review-state.spec.mjs plugins/adf/scripts/__tests__/review.spec.mjs plugins/adf/scripts/__tests__/deps-context.spec.mjs && git commit -m "feat(adf): a deps change gets one review round with the dependency context" && git push`.

### Task 11: `deps.mjs report` and archive

**Files:**
- Create: `plugins/adf/scripts/lib/deps/report.mjs`
- Modify: `plugins/adf/scripts/deps.mjs` (command `report`)
- Modify: `plugins/adf/scripts/lib/archive.mjs:354-359` (`isQuick` → `cycleOf`), `:391-398` (`checkStep`: `deps` checks `checkDepsSummary`, skips the specs base), `:502-503` (`mergeStep` skipped for `deps`, reason `dependency audit`), `:825-840` (`mrInput` `cycle: 'deps'`: goal, summary and policy from `deps.md`)
- Test: `plugins/adf/scripts/__tests__/deps-report.spec.mjs`, `archive.spec.mjs`

**Interfaces:**
- Produces:
  - `report(root, change, { today }) -> { ok, summary, vex, debts }`:
    - `deps.md` `## Policy`: the gate table of D1 as five lines, the runtime scope and the manager; `## Summary`: counts per class before (round 1) and after (last scan), the closed keys with their fix, the rulings, the stale lock files, the enrichment notes, the expired rules. The gate result line: `Gate: clean` or `Gate: <n> open` (open only by a `not_affected`/`debt` ruling).
    - `vex.json`: OpenVEX v0.2.0, `@context: "https://openvex.dev/ns/v0.2.0"`, `@id: "urn:adf:deps:<change>"`, `author: "adf"`, `timestamp`, `version: 1`, `statements: [{ vulnerability: { name: <first CVE or id>, aliases }, products: [{ "@id": "pkg:npm/<name>@<version>" }], status: "not_affected", justification }]` for each `not_affected` ruling. No file when there is none.
    - Debts (Ruling 4): each `debt` ruling and each open `runtime-medium`/`runtime-low` finding → `appendRecord(root, change, 'debt', { what: '<package>@<version> <ids> (due <date>)', reason: '<class>: <why>' })`; the due date is today + 90 days for Medium, + 180 for Low, + 30 for a gate finding ruled `debt`. Idempotent: an existing open debt record with the same `what` is not added again.
    - Refuses while the last scan has a gate finding with no ruling.
  - `archive.mjs`: `export const cycleOf = (root, change) => schemaOf(root, change).name`, `isQuick` kept as `cycleOf(...) === 'quick'` for its callers.
- [ ] **Step 1: Write the failing tests:** `deps-report.spec.mjs`: `report writes the summary, the VEX of a not_affected ruling and a due-dated debt per open Medium`; `report refuses an open gate finding with no ruling`; `a second report adds no second debt`. `archive.spec.mjs`: `a deps change archives with no spec merge and a deps.md summary` (mirror the quick archive test of the same file: change with `--schema deps`, a PASS `review.md`, `deps.md` filled).
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-report.spec.mjs plugins/adf/scripts/__tests__/archive.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the Interfaces block.
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/deps/report.mjs plugins/adf/scripts/deps.mjs plugins/adf/scripts/lib/archive.mjs plugins/adf/scripts/__tests__/deps-report.spec.mjs plugins/adf/scripts/__tests__/archive.spec.mjs && git commit -m "feat(adf): deps.mjs report writes the summary, the VEX and the due-dated debt; archive knows a deps change" && git push`.

### Task 12: Metrics and retro

**Files:**
- Modify: `plugins/adf/schema/metrics.schema.json:22`, `plugins/adf/contract/metrics-format.md:33`
- Modify: `plugins/adf/scripts/lib/metrics.mjs:41-42,209-281`, `plugins/adf/scripts/lib/window.mjs:513-514,578,757-764`, `plugins/adf/scripts/lib/retro.mjs:305,350-352`, `plugins/adf/scripts/lib/retro-render.mjs:58-64`
- Modify: `docs/guide/concepts/metrics.md`, `docs/guide/cycle/retro.md`
- Test: `metrics.spec.mjs`, `window.spec.mjs`, `retro.spec.mjs`

**Interfaces:**
- Produces: Ruling 16. `metrics.mjs`: `const cycle = meta?.schema === 'deps' ? 'deps' : meta?.schema === 'quick' ? 'quick' : 'full'`; `deps` nulls the same groups as quick with the reason `dependency audit: no <g>`; its tasks count is null with that reason. `window.mjs`: the `delta` loop skips `deps` like `quick`; `aggregates.deps` like `aggregates.quick`. `retro.mjs:350`: `const { quick, deps, ...full } = sidecar.aggregates`. `retro-render.mjs`: `CYCLES` gains `['deps', 'Dependency audit']`, shown only when a deps change exists.
- [ ] **Step 1: Write the failing tests:** `a deps change writes a metrics record of cycle deps`; `a deps record stays out of the full aggregates`; `the retro shows a Dependency audit section only when a deps change exists`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/metrics.spec.mjs plugins/adf/scripts/__tests__/window.spec.mjs plugins/adf/scripts/__tests__/retro.spec.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement**, and the guide pages and the contract line.
- [ ] **Step 4: Run** the command of Step 2. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/schema/metrics.schema.json plugins/adf/contract/metrics-format.md plugins/adf/scripts/lib/metrics.mjs plugins/adf/scripts/lib/window.mjs plugins/adf/scripts/lib/retro.mjs plugins/adf/scripts/lib/retro-render.mjs docs/guide/concepts/metrics.md docs/guide/cycle/retro.md plugins/adf/scripts/__tests__/metrics.spec.mjs plugins/adf/scripts/__tests__/window.spec.mjs plugins/adf/scripts/__tests__/retro.spec.mjs && git commit -m "feat(adf): metrics and retro report the dependency audit as a cycle of its own" && git push`.

### Task 13: The skill, the guide and the README

**Files:**
- Create: `plugins/adf/skills/deps-audit/SKILL.md`, `docs/guide/cycle/deps-audit.md`
- Modify: `plugins/adf/scripts/__tests__/skills.spec.mjs:25` (12 → 13), `README.md` (`## Commands`, a row after `/adf:quick`), `docs/guide/cycle/README.md` (the cycles table), `docs/guide/README.md` (section map), `docs/roadmap.md` (row 34 unchanged; add nothing)
- Test: `skills.spec.mjs`, `triggers.spec.mjs`, `flow-regression.spec.mjs`, `check-guide`

**Interfaces:**
- Produces:
  - Frontmatter: `name: deps-audit`; `description: Audit the project's dependencies for known vulnerabilities and fix them - scan the lock file, update in batches until the gate is clean, ask the developer about the rest, one merge request. Triggers on "audit dependencies", "dependency vulnerabilities", "npm audit", "fix vulnerable packages". Triggers may be phrased in any language.`; `argument-hint: <change name or nothing>`; `effort: medium`.
  - Body: the token line (`skills.spec.mjs:14-16`) and a blank line; the frame-binding sentence of `quick/SKILL.md:22-24` (the skill dispatches). Steps, each one script call or one dispatch, showing every `report` as it is:
    1. **Check.** `deps.mjs check --root <main>`. Refusal: show it, stop. `ask`: ask the question, then `deps.mjs settings --set '{"packageManager":"<m>"}' --commit`, run check again. `missing`: propose each, record on a yes with `settings.mjs set --key wholeSuiteCommand --value '"<c>"' --commit` or `deps.mjs settings --set '{"buildCommand":"<c>"}' --commit`. `expired`: show.
    2. **Resume or name.** As quick step 1 for a name (`changes.mjs find`, `schemaName` `deps`). A new run is named `deps-audit-<YYYYMMDD>`.
    3. **The change.** quick step 5 with `--schema deps` and the type `fix`; no scope gather. Then `workspace.mjs provision`, then `deps.mjs isolate`. Ledger phase `deps-scan`.
    4. **Write `## Goal`** of `deps.md`, `changes.mjs done deps`, `propose.mjs commit`, `forge.mjs open --summary "deps: audit and fix vulnerable dependencies"`.
    5. **Baseline.** `deps.mjs baseline`. `ok: false`: show, stop.
    6. **The loop.** `n = 1`. `deps.mjs scan --round n`, `deps.mjs plan --round n`, `deps.mjs apply --round n`, `deps.mjs scan --round n+1`, `deps.mjs converge --round n`. `next: round`: n + 1, repeat. Otherwise go on. Ledger phase `deps-fix` before the first apply. The session reads only each `report`.
    7. **Residual.** Ledger `deps-residual`. `deps.mjs residual-input`. `empty`: go to step 10. Dispatch one read-only agent named `deps-residual` at `agent`, with the text of `file`; `deps.mjs residual-check --file <reply>`; a refusal goes back once.
    8. **Rulings.** Ledger `deps-decide`. One question per item, the options of the reply, `recommend` first and marked. Write the rulings file, `deps.mjs decide --file <it>`.
    9. **Execute.** Code of each `patch`, `fork`, `replace` and `major` ruling, committed with `commit.mjs`; then `deps.mjs apply --rulings`, then `deps.mjs scan --round <n+1>`. A gate finding still open goes back to step 8 once; then it is `debt`.
    10. **Review.** Ledger `deps-verify`. `deps.mjs tests`, `deps.mjs review-context`, then quick step 8 as written (one round).
    11. **End.** `deps.mjs report`, commit `deps.md` and the records, then quick step 9 (archive).
  - Guide page `docs/guide/cycle/deps-audit.md`, `sources:` `plugins/adf/skills/deps-audit/**`, `plugins/adf/scripts/deps.mjs`, `plugins/adf/scripts/lib/deps/**`, `plugins/adf/schema/deps/**`, `plugins/adf/schema/deps-residual.schema.json`, `plugins/adf/schema/prompts/deps-residual.md`. Sections: When to use it, What it needs (`osv-scanner`, the network hosts), The gate (D1 table), The loop, The residual and the rulings, The records and the logs, Settings (`deps`), What it does not do.
  - README row: `` | `/adf:deps-audit` | To find and fix the known vulnerabilities in the project's dependencies. | Scans the lock file, updates in batches until no KEV, malicious or high runtime finding is left, asks about the rest, and opens one merge request. | ``
- [ ] **Step 1: Write the failing test:** `skills.spec.mjs:25` expects 13.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test`. Expected: FAIL (12 skills; README table check of `flow-regression.spec.mjs:282-292` once the skill exists).
- [ ] **Step 3: Implement** the skill, the guide page, the README row and the two index pages. Keep every sentence that another surface states with MUST/NEVER out of the skill (point to it instead).
- [ ] **Step 4: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test`. Expected: PASS.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/skills/deps-audit plugins/adf/scripts/__tests__/skills.spec.mjs docs/guide/cycle/deps-audit.md docs/guide/cycle/README.md docs/guide/README.md README.md && git commit -m "feat(adf): the /adf:deps-audit skill and its guide page" && git push`.

### Task 14: The whole loop on a fixture project

**Files:**
- Create: `plugins/adf/scripts/__tests__/deps-flow.spec.mjs`, fixtures `plugins/adf/scripts/__tests__/fixtures/deps/osv-r1.json`, `osv-r2.json`, `osv-r3.json`

**Interfaces:**
- Consumes: every command of `deps.mjs`.

- [ ] **Step 1: Write the test** `the loop closes what scripts can and hands the rest to the residual`: a `host()` worktree, `package.json` with `minimist ^1.2.0` (direct) and a lock file; stub runner: `osv-scanner` returns `osv-r1.json` (minimist KEV, `pkg-t` transitive High fixed same major, `pkg-m` High fixed only in the next major), then `osv-r2.json` (minimist closed; `pkg-t` still open after `refresh`), then `osv-r3.json` (`pkg-t` closed by `override`); every install, build and suite returns 0. Run `check`, `isolate`, `baseline`, then rounds 1 and 2 of scan, plan, apply, scan, converge. Assert: round 1 plan kinds `bump` (minimist), `refresh` (pkg-t), `major` (pkg-m); round 2 plan `override` (pkg-t); `converge --round 2` gives `residual`; `residual-input` lists `pkg-m` alone; two commits from the loop; `package.json` holds the override for `pkg-t`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/deps-flow.spec.mjs`. Expected: PASS when Tasks 1–13 are right; a failure is a defect of the task that owns the failing command: fix it there.
- [ ] **Step 3: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/__tests__/deps-flow.spec.mjs plugins/adf/scripts/__tests__/fixtures/deps && git commit -m "test(adf): the dependency audit loop on a fixture project" && git push`.
