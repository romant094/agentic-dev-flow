# Iteration 29 — Flow blockers: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the five defects that break the host or stop the flow: the suite's temp dirs (#78), the variant test at review (#68), the merge of a group with no commits (#76), the two single-group rules (#77) and the tree guard on a parallel session's work (#67).

**Architecture:** `test/env.mjs` gives each test process one temp dir and removes it on exit. `isTestOf` takes the issue's variant pattern. `mergeGroup` puts an empty commit on a group branch whose tip is HEAD, so the merge has two parents. One `singleGroup` rule serves `schedule` and `planDispatch`, and every caller of `planDispatch` passes the frozen groups of the open apply round. The guard records the Files of the round's tasks at snapshot. At compare it fails a move in another worktree only when the move touches one of those paths.

**Tech Stack:** Node 20+, standard library only, `node:test`, real git repositories in the specs (`__tests__/git-host.mjs`, the `host()` of `apply-git.spec.mjs`).

**Spec:** `docs/iterations/29-flow-blockers.md`

## Global Constraints

- Generic only: no names of usage projects, no tracker keys of other projects and no host paths in the plugin code, tests or docs. Test fixtures use generic names.
- Every deterministic step is a script; the model only reasons.
- Each change has tests. Chain `npm test && git commit`, never `;`. Run tests with `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test` (about 2 minutes; 5 skips for ADF_ORIGIN/OPENSPEC_DIST are expected).
- Conventional Commits. Push after each commit. Never force-push. Never `git stash`.
- No `Co-Authored-By` trailer and no tool credit in commits.
- The core `adf` version stays 0.22.0 (it equals the package version until the release); entries go under the existing `## [Unreleased]` heading in `CHANGELOG.md`, in its `### Fixed` subsection (create it below the existing ones if missing).
- A flow change updates its guide pages in the same commit; `npm test` runs `check-guide`.
- Repository text is in English, in the short controlled style of the existing docs.
- Branch `fix/29-flow-blockers` (checked out); one pull request into `main`.
- `npm test` also runs `check-lessons`: keep every phrase that `docs/lessons/*.md` cites, in particular `Proves a dispatch wrote only where it was sent.` in `lib/guard.mjs`, `Dispatch in rounds, under the tree guard.` in `schema/instructions/apply.md`, and the spec names `the guard passes a dispatch that wrote only in its target`, `guard.mjs snapshot computes its targets from the round`, `a failed git read stops the group scripts and is reported by the guard`, `then writes both files, commits them and records the round` and `a fix commit touches the finding file, its tests or both`.

## Rulings on what the design leaves open

1. **The single-group rule lives in `lib/dispatch.mjs`, not `lib/plan.mjs`.** `lib/plan.mjs` imports `lib/dispatch.mjs` (the graph parser), so the design's location would make an import cycle. The rule goes next to `parseExecutionGraph`, the one parser of the graph, and `schedule` imports it. There is still one rule for both callers.
2. **The frozen groups reach `planDispatch` through its tree argument** (`frozen`, default `[]`), because `lib/dispatch.mjs` reads nothing itself. `lib/ledger.mjs` gets `frozenOf(root, change)`. The four callers that place a task pass it: `scripts/dispatch.mjs`, `lib/guard.mjs` `targetsOf`, `lib/reply.mjs` `replyContext` (it checks an impl's commits in that worktree) and `lib/tdd-proof.mjs` `taskProof`. `scripts/plan.mjs` drops its private copy.
3. **"This change's own worktrees"** are the non-main checkouts that hold this change's directory: the change worktree and its group worktrees. A move there fails, as today. This change's base-check worktree is at the base and holds no change directory, so it follows the rule for other worktrees.
4. **"A snapshot with no branch recorded"** is an entry with no `branch` key (written before `foreign` existed). A detached checkout (`branch: null`) follows the new rule. A `guard.json` with no `paths` key (written before this rule) also fails every move.
5. **The "records advanced" proof goes**, and the snapshot stops recording the record stamps. Off the round's paths every move is `foreign` anyway. On a path of the round the design excuses only commits that the other change's records name. That proof excuses only the paths of those commits: an uncommitted edit of a round path still fails.
6. **The round's paths are computed once, at snapshot, and stored in `guard.json` as `paths`.** These are the Files entries of the round's tasks, read as `taskMatchers` reads them (`plannedPaths(task.text).paths`). Compare matches each move path with `pathMatcher`. The tasks of a dispatch come from one rule that the reply check already uses: `scopeOf` in `lib/reply.mjs` moves to `lib/plan.mjs` as `dispatchTasks`. Every dispatch with no task and no group names every task of the plan.
7. **The status paths of a move** are the paths of the `git status --porcelain` lines in one recorded status and not in the other. A rename line gives both sides of ` -> `, and surrounding `"` are removed. When git cannot read the diff of the commits, the move fails.
8. **#76: `mergeOf` reads `empty` as "the merge commit's tree equals its first parent's tree".** The old test (the tip is in the first parent) is false after the new empty commit, so a rerun would lose `empty: true` and get a merge review for nothing.
9. **#78 gets no `CHANGELOG.md` entry.** It changes the repository's test suite, not the flow or a plugin, and the changelog lists only those (its header).
10. **Guide pages:** #67 changes `docs/guide/cycle/apply.md`, and its `sources:` gain the guard scripts. #77 adds one sentence to the same page, which lists `lib/dispatch.mjs` as a source. #76 adds one sentence to `docs/guide/concepts/worktrees.md`, which lists `lib/groups.mjs`. No guide page states the rule of #68.

## Review Focus

1. A file whose bare name holds regex characters, such as a route file `app/[id].tsx` with `app/[id].spec.tsx` or `app/[id].variant.spec.tsx`. Both are its tests, and `app/x.spec.tsx` is not a test of `app/[x].tsx` (Task 2, the `a test of a file is a test file named after it` assertions).
2. A staged rename in another worktree whose old path is a round path (`R  src/a.ts -> src/c.ts`): the round fails with `touched: ['src/a.ts']` (Task 5, `a move in another worktree on a path of the round fails, and the report names the paths it touched`).
3. A round path that is a directory (`src/lib/`), and a new untracked file under it in a worktree of no change: the round fails (Task 5, the same test).
4. `group-merge` called again after an empty-commit merge: `already` and `empty` are both true, so the orchestrator dispatches no merge review (Task 3, `a group with no commits whose tip is HEAD gets an empty commit first, so its merge has two parents and counts as merged`).
5. An apply round whose frozen groups leave two live wave-1 groups, or that freezes only a wave-2 group: it is not single, and its tasks keep their group worktrees (Task 4, the `a task runs in its group worktree, or in the change worktree when wave 1 has one group` assertions).

---

### Task 1: One temp dir per test process (#78)

**Files:**
- Modify: `test/env.mjs:1-4`
- Modify: `package.json:8` (the `test` script)
- Test: Create `test/__tests__/env.spec.mjs`

**Interfaces:**
- Produces: in every process that loads `test/env.mjs`, `TMPDIR`, `TMP` and `TEMP` name one new dir `adf-test-<random>` (made with `mkdtempSync(join(tmpdir(), 'adf-test-'))` before the variables change). An `exit` listener removes it with `rmSync(dir, { recursive: true, force: true })`, in a `try` so that a failed removal never fails the run. Child processes inherit the variables, so a process that loads `env.mjs` again makes its dir inside its parent's.

- [ ] **Step 1: Write the failing tests** in `test/__tests__/env.spec.mjs` (`ENV` is `join(dirname(fileURLToPath(import.meta.url)), '..', 'env.mjs')`):
  - `os.tmpdir() and the TMPDIR, TMP and TEMP variables name one adf-test dir of this process` — `process.env.TMPDIR`, `TMP` and `TEMP` each equal `tmpdir()`; `basename(tmpdir())` matches `/^adf-test-/`; `existsSync(tmpdir())` is true.
  - `a process that loads env.mjs removes its temp dir and what it wrote there on exit, also on a throw` — `spawnSync(process.execPath, ['--import', pathToFileURL(ENV).href, '-e', code], { encoding: 'utf8' })`. Here `code` makes `join(tmpdir(), 'sub')`, writes `f.txt` in it, prints `tmpdir()` with `require('node:fs').writeSync(1, ...)` (a synchronous write, so no output is lost at a throw), and then throws `new Error('boom')`. Assert `status` is 1, the printed dir starts with `tmpdir()` and differs from it, and `existsSync(printed)` is false. Then run it once more with `process.exit(0)` in place of the throw: status 0, dir gone.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test test/__tests__/env.spec.mjs`. Expected: both tests fail (the variables keep the system dir).
- [ ] **Step 3: Implement** the Interfaces block in `test/env.mjs`. Keep the deletion of the runtime variables. Extend the header comment: one temp dir per process, removed on exit, so a run leaves nothing in the system temp dir. Add `test/__tests__/*.spec.mjs` to the `node --test` file list in `package.json`, after `scripts/parity/__tests__/*.spec.mjs`.
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Run the whole suite and count the leftovers:** `before=$(ls -d "${TMPDIR:-/tmp}"/adf-* 2>/dev/null | wc -l)`, then `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test`, then the same count again. Expected: all tests pass, and the count after equals `before`.
- [ ] **Step 6: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add test/env.mjs test/__tests__/env.spec.mjs package.json && git commit -m "test: keep the suite's temp files in one dir per process, removed on exit (#78)" && git push`.

### Task 2: A variant test is a test of its file (#68)

**Files:**
- Modify: `plugins/adf/scripts/lib/review-state.mjs:59-63`
- Modify: `CHANGELOG.md:25` (`### Fixed` of `## [Unreleased]`)
- Test: `plugins/adf/scripts/__tests__/review-state.spec.mjs:229-233,250-259`

**Interfaces:**
- Produces: `isTestOf(test: string, file: string) -> boolean`, same signature. True when `test !== file`, `isTestFile(test)` is true, and the bare name of `test` (its file name without the last extension) is `test_<bare>` or matches `^<bare>(\.[\w-]+)*[._-](test|spec)$`. Here `<bare>` is the bare name of `file`, regex-escaped.

- [ ] **Step 1: Write the failing tests.**
  - Extend `a test of a file is a test file named after it`. Keep its assertions and add these. True: `isTestOf('src/Name.variant.spec.tsx', 'src/Name.tsx')`, `isTestOf('src/Name.a.b-c.test.ts', 'src/Name.ts')`, `isTestOf('src/a.service.spec.ts', 'src/a.ts')` (the width of the pattern, accepted), `isTestOf('app/[id].spec.tsx', 'app/[id].tsx')`, `isTestOf('app/[id].variant.spec.tsx', 'app/[id].tsx')` and `isTestOf('src/a+b.spec.ts', 'src/a+b.ts')`. False: `isTestOf('src/a-b.spec.ts', 'src/a.ts')` (a hyphen joins a name, only a dot starts a variant), `isTestOf('src/Name.variant.tsx', 'src/Name.tsx')`, `isTestOf('app/x.spec.tsx', 'app/[x].tsx')` and `isTestOf('src/aab.spec.ts', 'src/a+b.ts')`.
  - In `a fix commit touches the finding file, its tests or both; …`, the `tested` fix also writes `'src/a.variant.spec.ts': 'test a1 variant\n'`. Its `out.files` and `out.tests` both become `['src/__tests__/a.spec.ts', 'src/a.variant.spec.ts', 'tests/test_a.py']`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/review-state.spec.mjs`. Expected: the two tests fail.
- [ ] **Step 3: Implement** `isTestOf` as the Interfaces block says, with a local escape helper as the other modules have. Update the comment above it with a variant example (`Name.variant.spec.tsx` for `Name.tsx`). In `CHANGELOG.md`, put this line first under `### Fixed` of `## [Unreleased]`, above the `adf-jira` lines:
  `- The review stage accepts a fix commit that changes a variant test of the finding's file, such as \`Name.variant.spec.tsx\` for \`Name.tsx\`.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/review-state.mjs plugins/adf/scripts/__tests__/review-state.spec.mjs CHANGELOG.md && git commit -m "fix(adf): a variant test such as Name.variant.spec.tsx is a test of Name.tsx at review (#68)" && git push`.

### Task 3: The merge of a group with no commits has two parents (#76)

**Files:**
- Modify: `plugins/adf/scripts/lib/groups.mjs:20,78-104,124-135`
- Modify: `docs/guide/concepts/worktrees.md:54`, `CHANGELOG.md` (`### Fixed`)
- Test: `plugins/adf/scripts/__tests__/apply-git.spec.mjs` (after the test at lines 90-112)

**Interfaces:**
- Produces: `mergeGroup` keeps its result shape. When the group branch never moved and its tip equals the change worktree's HEAD, it first makes `E = git commit-tree <tip>^{tree} -p <tip> -m "chore(${COMMIT_SCOPE}): group <n> of <change> has no commits"`. Then it moves the branch with `git update-ref -m <that subject> refs/heads/<group branch> E <tip>`, and the merge takes `E` as its second parent. `commit-tree` runs no hook. When the tip differs from HEAD, the merge is the same as today.
- Produces: `mergeOf(git, tip)` returns `empty: true` when `<merge>^{tree}` equals `<first parent>^{tree}`.

- [ ] **Step 1: Write the failing tests** in `apply-git.spec.mjs`:
  - `a group with no commits whose tip is HEAD gets an empty commit first, so its merge has two parents and counts as merged`. Set up with `host()`, `addGroup(change, { change: 'add-x', group: 1 })`, and keep `before = git(change, 'rev-parse', 'HEAD')` and its tree. Then `merged = mergeGroup(...)`. Assert: `[merged.merged, merged.empty, merged.already]` is `[true, true, false]`. `git(change, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length` is 3. `git(change, 'log', '-1', '--format=%s', 'HEAD^2')` is `'chore(adf): group 1 of add-x has no commits'`. `HEAD^2^` is `before`. The branch `feat/add-x--group-1` is at `HEAD^2`. `HEAD^{tree}` is the old tree. `groupState(change, 'add-x')(1).merged` is true. `git(groupRoot, 'status', '--porcelain')` is `''`. A second `mergeGroup` returns `already: true`, `empty: true` and the same `mergeCommit`. `removeGroup` then removes the worktree.
  - `a one-parent merge commit an earlier version made heals on a rerun of group-merge`. Set up with `host()` and `addGroup` group 1, and keep `tip`. Then `x = git(change, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-p', 'HEAD', '-m', "Merge branch 'feat/add-x--group-1' into feat/add-x")` and `git(change, 'merge', '-q', '--ff-only', x)`. Assert `groupState(...)(1).merged` is false (the defect). Then `mergeGroup`: `merged` and `empty` are true. The parents of the new HEAD are `[x, tip]`. `groupState(...)(1).merged` is true.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/apply-git.spec.mjs`. Expected: the first test fails (one parent, `merged` false). The second may already pass. It pins the heal.
- [ ] **Step 3: Implement** the Interfaces block. Import `COMMIT_SCOPE` from `./layout.mjs`. Rewrite the comment above `mergeGroup`: the empty commit, its subject, why it is there, and the heal on a rerun. Rewrite the comment of `mergeOf`: empty means the merge changed no file. In `worktrees.md`, after the sentence on the merge commit, add a sentence: a group whose tasks committed nothing, such as a bench pass, first gets one empty commit `chore(adf): group <n> of <change> has no commits` on its branch, so its merge commit has two parents. In `CHANGELOG.md`, put this line below the Task 2 line:
  `- A group with no commits counts as merged. Its branch gets one empty commit, \`chore(adf): group <n> of <change> has no commits\`, so the merge commit has two parents. A rerun of \`group-merge\` repairs a merge commit with one parent that an earlier version made.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/groups.mjs plugins/adf/scripts/__tests__/apply-git.spec.mjs docs/guide/concepts/worktrees.md CHANGELOG.md && git commit -m "fix(adf): a group with no commits gets an empty commit, so its merge has two parents (#76)" && git push`.

### Task 4: One single-group rule for the schedule, the dispatch and the guard targets (#77)

**Files:**
- Modify: `plugins/adf/scripts/lib/dispatch.mjs:190-256` (add `singleGroup`), `:390-393,472` (`planDispatch`)
- Modify: `plugins/adf/scripts/lib/plan.mjs:14,733` (`schedule` uses `singleGroup`)
- Modify: `plugins/adf/scripts/lib/ledger.mjs:205-219` (add `frozenOf`), `plugins/adf/scripts/plan.mjs:109-110` (import it)
- Modify: `plugins/adf/scripts/dispatch.mjs:652-654`, `plugins/adf/scripts/lib/guard.mjs:131-146`, `plugins/adf/scripts/lib/reply.mjs:344-355`, `plugins/adf/scripts/lib/tdd-proof.mjs:209-224`
- Modify: `plugins/adf/schema/instructions/apply.md:583-585`, `docs/guide/cycle/apply.md:81-88`, `CHANGELOG.md` (`### Fixed`)
- Test: `plugins/adf/scripts/__tests__/dispatch.spec.mjs:201-209`, `plugins/adf/scripts/__tests__/plan.spec.mjs:562-606`, `plugins/adf/scripts/__tests__/tdd-proof.spec.mjs:115-140`

**Interfaces:**
- Produces:
  - `singleGroup(groups: Array<{ letter: string, wave: number }>, frozen: string[] = []) -> boolean` in `lib/dispatch.mjs`. It is true when exactly one group has `wave === 1` and is not in `frozen`. Its comment says it is the one rule for `schedule` and `planDispatch`.
  - `planDispatch(inputs, { root, main, planText, exists, frozen = [] })`. A task dispatch runs in `root` when `singleGroup(parseGraph(planText), frozen)` is true.
  - `frozenOf(root: string, change: string) -> string[]` in `lib/ledger.mjs`: `applyRound(readRecords(root, change))?.frozen ?? []`.

- [ ] **Step 1: Write the failing tests.**
  - In `dispatch.spec.mjs`, import `singleGroup` from `../lib/dispatch.mjs` and extend `a task runs in its group worktree, or in the change worktree when wave 1 has one group`. `planDispatch({ change: CHANGE, role: 'impl', task: 3 }, { ...tree(root), frozen: ['A'] }).worktree` is `root`. With `frozen: ['C']` it is `join(MAIN, '.claude', 'worktrees', \`${CHANGE}--group-2\`)` (a frozen wave-2 group leaves two live wave-1 groups). `[singleGroup(parseGraph(PLAN)), singleGroup(parseGraph(PLAN), ['A']), singleGroup(parseGraph(PLAN), ['A', 'B'])]` is `[false, true, false]`.
  - In `plan.spec.mjs`, extend `plan.mjs reopen: refused without a committed FAIL; then writes both files, commits them and records the round` after the `applyStatus` assertion (the round froze A and B, and its task 4 is in group C). `(await import('../dispatch.mjs')).run(['plan', '--change', 'add-x', '--role', 'impl', '--task', '4', '--root', change]).worktree` is `change`. `(await import('../lib/reply.mjs')).replyContext(change, 'add-x', 'T4 impl').worktree` is `change`. `(await import('../lib/guard.mjs')).targetsOf(change, 'add-x', ['T4 impl'])` deep-equals `[{ name: 'T4 impl', worktree: change }]`.
  - In `tdd-proof.spec.mjs`, `doneTask` takes a third parameter, `plan = PLAN`, which goes to `host`. New test `a test-first task of an apply round is proved in the change worktree`. Use `ROUND = PLAN.replace('| A | 1 | x | 1 |', '| A | 2 | x | 1 |\n| B | 1 | x | 1 |')` and `doneTask(TEST, ['node_modules'], ROUND)`. Then call `appendScripted(change, 'add-x', 'apply-round', { round: '1', checks: 'tree', task: '2.1', group: 'B', base: 'b', verify: 'v', frozen: 'A' })`. Call `taskProof(change, 'add-x', 1, { planText: ROUND, main: root, prove })`, where `prove` pushes its `worktree` to `seen` and returns `{ proof: true, commit }`. `seen` deep-equals `[change]`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/dispatch.spec.mjs plugins/adf/scripts/__tests__/plan.spec.mjs plugins/adf/scripts/__tests__/tdd-proof.spec.mjs`. Expected: the three tests fail (`singleGroup` is not exported, and the worktree is a group worktree).
- [ ] **Step 3: Implement** the Interfaces block. `schedule` computes `single` with `singleGroup(rows, frozen)` and keeps its `wave1` list for the default `dependsOn`. `scripts/plan.mjs` imports `frozenOf` from `lib/ledger.mjs` and drops its own. Each of the four callers adds `frozen: frozenOf(root, change)` to the tree it passes. In `schema/instructions/apply.md:583-585`, the sentence that lists who counts the frozen groups merged also names `dispatch.mjs` and `guard.mjs`. In `docs/guide/cycle/apply.md`, under the apply-round steps, add: the groups merged before the round do not count, so a round with one group of its own runs its tasks in the change worktree. In `CHANGELOG.md`, put this line below the Task 3 line:
  `- In an apply round after a verify \`FAIL\`, the dispatch and the tree guard put the round's task in the change worktree when the round has one group of its own, as the schedule does. Before, the implementer went to a group worktree that did not exist.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/dispatch.mjs plugins/adf/scripts/lib/plan.mjs plugins/adf/scripts/lib/ledger.mjs plugins/adf/scripts/plan.mjs plugins/adf/scripts/dispatch.mjs plugins/adf/scripts/lib/guard.mjs plugins/adf/scripts/lib/reply.mjs plugins/adf/scripts/lib/tdd-proof.mjs plugins/adf/schema/instructions/apply.md docs/guide/cycle/apply.md CHANGELOG.md plugins/adf/scripts/__tests__/dispatch.spec.mjs plugins/adf/scripts/__tests__/plan.spec.mjs plugins/adf/scripts/__tests__/tdd-proof.spec.mjs && git commit -m "fix(adf): one single-group rule for the schedule, the dispatch and the guard targets (#77)" && git push`.

### Task 5: The tree guard fails a move in another worktree only on a path of the round (#67)

**Files:**
- Modify: `plugins/adf/scripts/lib/guard.mjs` (the whole file: header 1-25, classification 50-76, verdict 101-125, `snapshot` 148-162, `compare` 164-188; add `roundPaths`)
- Modify: `plugins/adf/scripts/guard.mjs:1-16,38-41`
- Modify: `plugins/adf/scripts/lib/plan.mjs:748-753` (add `dispatchTasks`), `plugins/adf/scripts/lib/reply.mjs:72,336-341,354` (use it, drop `scopeOf` and the unused `parseGraph` import)
- Modify: `plugins/adf/schema/instructions/apply.md:127-133`, `docs/guide/cycle/apply.md:1-9,55`, `CHANGELOG.md` (`### Fixed`)
- Test: `plugins/adf/scripts/__tests__/apply-git.spec.mjs:141-193` (replaced), `:297-315` (extended)

**Interfaces:**
- Consumes: Task 4's `targetsOf` (it passes `frozen`).
- Produces:
  - `dispatchTasks(planText: string, parts: { task?: number, group?: string }) -> number[]` in `lib/plan.mjs`. It is the body of `scopeOf`: the task, the tasks of the group in the Execution Graph (`[]` for an unknown group), or every task of the plan. `lib/reply.mjs` uses it in place of `scopeOf`.
  - `roundPaths(root, change, names: string[]) -> string[]` in `lib/guard.mjs`. It reads `plan.md` (none gives `[]`), parses each name with `parseName` (a name not in the fixed form throws as `targetsOf` does), and takes `dispatchTasks` of each. It returns the sorted, unique `plannedPaths(task.text).paths` of those tasks.
  - `snapshot(root, { change, targets, dispatches?, paths = [] }) -> { dispatches?, watched: string[], targets, paths }`. `guard.json` is `{ dispatches?, targets, paths, watched }`. Each watched entry is `{ head, branch, status }` plus `main: true`, `own: true` (a non-main checkout that holds this change's directory) or `changes: [...]` (the other active changes it holds). It has no `records`.
  - `compare(root, { change }) -> { ok, dispatches?, targets, changed: [{ root, before, after, touched? }], foreign: [{ root, reason, before, after }] }`.
  - The verdict on a moved checkout, in order:
    1. `guard.json` has no `paths`, or the entry has no `branch` key: fail.
    2. The main checkout: today's rule (only a fast-forward of a protected branch, status unchanged, is foreign).
    3. `own`: fail.
    4. Gone (`after.head === null`): foreign.
    5. Otherwise, collect the move's paths: the commit paths (`git diff --name-only <before.head> <after.head>` when the head moved; an unreadable diff fails the move) and the status paths (Ruling 7). When `changes` is set and the other change's records name every new commit (today's test), drop the commit paths. `touched` is the remaining paths that some `pathMatcher(p)` of `paths` covers, sorted and unique. A non-empty `touched` fails, with `touched`. Otherwise the move is foreign.
  - The reason texts:
    - `commits on <branch> in the worktree of another active change: <names>'s own records name every new commit` (the records proof, as today);
    - `a move in the worktree of another change (<names>) that touches no path of the round`;
    - `a move in a worktree of no change that touches no path of the round`;
    - `the worktree of another change (<names>) is gone` and `a worktree of no change is gone`;
    - `a fast-forward of <branch> in the main checkout` (as today).
  - `scripts/guard.mjs snapshot` passes `paths: roundPaths(root, change, names)`.

- [ ] **Step 1: Write the failing tests** in `apply-git.spec.mjs`. Add `readFileSync` to the `node:fs` import. Replace `the guard reports a commit in another change's worktree and a fast-forward of the main checkout as foreign` with three tests. Each sets up `other` (change `add-b`, with `adf/changes/add-b/tasks.md` committed and `.superpowers/sdd/add-b/` made) and, where named, `stray` (`create(root, { change: 'fix-y', … })`, no change directory).
  - `the guard reports a move in another change's worktree or a worktree of no change as foreign when it touches no path of the round`, with `round = () => snapshot(change, { change: 'add-x', targets: [change], paths: ['src/a.ts'] })`.
    - First round: commit `b.txt` in `other`, write an untracked `wip.txt` in `stray`, and `git(root, 'merge', '-q', '--ff-only', 'feat/add-b')`. `ok` is true and `changed` is `[]`. The reasons match `/a move in the worktree of another change \(add-b\) that touches no path of the round/`, `/a move in a worktree of no change that touches no path of the round/` and `/fast-forward of develop/`.
    - Second round: `git(other, 'reset', '-q', '--hard', 'HEAD~1')`, an untracked file in `other`, and `git(stray, 'checkout', '-q', '-b', 'fix/elsewhere')`. `ok` is true, and `foreign` lists `other` and `stray`.
    - Third round: a commit in the main checkout. `ok` is false and `changed` lists `[root]`.
  - `a move in another worktree on a path of the round fails, and the report names the paths it touched`, with `paths: ['src/a.ts', 'src/lib/']`. The local `commitIn` makes no directory, so make `src/` and `src/lib/` with `mkdirSync` first.
    - A commit of `src/a.ts` in `other` and an untracked `src/lib/x.ts` in `stray`. `ok` is false. `changed.map((c) => [c.root, c.touched])` holds `[other, ['src/a.ts']]` and `[stray, ['src/lib/x.ts']]`. `foreign` is `[]`.
    - Next round: `git(other, 'mv', 'src/a.ts', 'src/c.ts')`. `changed` is `[[other, ['src/a.ts']]]`. Move the file back.
    - Next round: commit `src/a.ts` in `other` and write `attempts.jsonl` in its records with `{ event: 'valid', name: 'T1 impl', result: { commits: [{ sha }] } }`. `ok` is true and the reason matches `/add-b's own records name every new commit/`.
    - Next round: an uncommitted edit of `src/a.ts` in `other`. `changed` is `[[other, ['src/a.ts']]]`.
  - `a removed worktree that is not this change's is foreign; a snapshot with no paths or no branch fails every move`.
    - Snapshot, then `git(root, 'worktree', 'remove', '--force', stray)`. `ok` is true and the reason matches `/a worktree of no change is gone/`.
    - Make a worktree `fix-z` of no change and snapshot. Delete `paths` from `join(change, '.superpowers/sdd/add-x/guard.json')` and commit in `fix-z`. `changed` lists the `fix-z` worktree.
    - Snapshot again, delete `watched[<fix-z>].branch`, and commit in `fix-z`. `changed` lists it again.
  - Extend `guard.mjs snapshot computes its targets from the round's dispatch names`. `snap.paths` is `['src/t1.ts', 'src/t2.ts']`. `roundPaths(change, 'add-x', ['T1 fix r1'])` is `['src/t1.ts']`. `['merge-review B']` gives `['src/t2.ts']`. `['final-review']` gives `['src/t1.ts', 'src/t2.ts']`. Import `roundPaths` from `../lib/guard.mjs`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/apply-git.spec.mjs plugins/adf/scripts/__tests__/reply.spec.mjs`. Expected: the new and the extended guard tests fail. `reply.spec.mjs` passes.
- [ ] **Step 3: Implement** the Interfaces block. Remove `recordStamps`, and keep `recordFiles` for the records proof. Rewrite the header of `lib/guard.mjs`, keeping its first sentence, to state:
  - the watched checkouts;
  - the rule for the main checkout, this change's own worktrees and every other worktree;
  - the round's paths and where they come from;
  - the records proof;
  - the old snapshots;
  - the accepted costs from the design: a parallel change on a file of the round stops it, and a stray write of ours to a path no task names passes as `foreign`.

  Rewrite the `compare` part of the usage comment in `scripts/guard.mjs` (`paths` in the snapshot result, `touched`, the new `foreign`). Rewrite the paragraph at `schema/instructions/apply.md:127-133` (`ok` false and `changed` with `touched`; `foreign` and its reasons; keep "They do not stop the round and need no deviation; name them in the report" and the rest of the paragraph). Rewrite the guard paragraph of `docs/guide/cycle/apply.md:55`:
  - apply stops for a move in the main checkout, in a worktree of this change, or on a file that the round's tasks name;
  - every other move is `foreign`: a commit, an uncommitted edit, a branch switch, a rewind or a removed worktree, in the worktree of another change or of no change;
  - commits that the records of the other change name are `foreign` even on a file of the round;
  - in the main checkout, only a fast-forward of a protected branch, such as a `git pull`, is `foreign`;
  - the report names the files of the round that a stopping move touched.

  Add `plugins/adf/scripts/guard.mjs` and `plugins/adf/scripts/lib/guard.mjs` to the page's `sources:`. In `CHANGELOG.md`, put this line below the Task 4 line:
  `- The tree guard reports a move in another change's worktree or in a worktree of no change as \`foreign\`: a commit, an uncommitted edit, a branch switch, a rewind or a removed worktree. Such a move fails the round only when it touches a file that the round's tasks name, and the report names those files. The main checkout and the change's own worktrees keep the old rule.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/guard.mjs plugins/adf/scripts/guard.mjs plugins/adf/scripts/lib/plan.mjs plugins/adf/scripts/lib/reply.mjs plugins/adf/schema/instructions/apply.md docs/guide/cycle/apply.md CHANGELOG.md plugins/adf/scripts/__tests__/apply-git.spec.mjs && git commit -m "fix(adf): the tree guard fails a move in another worktree only on a path of the round (#67)" && git push`.

### Task 6: The result of the iteration

**Files:**
- Modify: `docs/iterations/29-flow-blockers.md` (a `## Result` section at the end)

- [ ] **Step 1: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test`. Expected: all pass with the 5 expected skips; `check-lessons`, `check-release` and `check-guide` are ok.
- [ ] **Step 2: Check the diff for host data:** run `git diff main -- plugins docs/guide CHANGELOG.md test package.json | grep -n -E '^\+.*(/Users/|/home/|[A-Z][A-Z0-9]+-[0-9]+)'`. Expected: no host path, and no tracker key except generic ones and names such as `UTF-8`. Read the diff for usage project names. Expected: none.
- [ ] **Step 3: Write `## Result`:**
  - "Built on the branch `fix/29-flow-blockers`. Nothing is released."
  - `### What each defect became`: one bullet each for #78, #68, #76, #77 and #67, with its commit (`git log --oneline main..HEAD`).
  - `### Decided during the build`: the plan's ten rulings in one line each, then any ruling made during the build.
- [ ] **Step 4: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add docs/iterations/29-flow-blockers.md && git commit -m "docs(iterations): the result of iteration 29" && git push`.
- [ ] **Step 5: Whole-branch review** by a fresh reviewer against the design and this plan. Fix what it confirms, each fix its own commit with the test gate.
- [ ] **Step 6: Open the pull request** into `main` with `gh pr create`. Title: `fix(adf): flow blockers (#78, #77, #76, #67, #68)`. The body lists the five fixes by issue number and the accepted cost of #67. It has no tool credit.
