# Iteration 29 — Flow blockers

## Goal

Fix the five open defects that break the host or stop the flow: #78, #77, #76, #67 and #68.

## Intent

On 2026-12-07 the developer ordered the open bug fixes by severity, most critical first. This
iteration takes the first group: a defect here stops a run, and the developer must work around it
by hand or the host fails. The suite's temp files stopped a macOS host at boot (#78). An apply
round dispatched an implementer into a worktree that does not exist (#77). A group with no
commits never counts as merged, so apply never reports `complete` (#76). The tree guard stops a
round on the work of a parallel session (#67). The review stage refuses a correct fix that updates
a variant test (#68).

## What exists (checked 2026-12-07, at f97acfa)

- **The suite's temp dirs (#78).** 88 spec files create temp dirs with
  `mkdtempSync(join(tmpdir(), ...))`, and 65 of them never remove them. One run leaves about 1,500
  dirs and 89,000 files in `$TMPDIR`. `test/env.mjs` is loaded with `node --import` before every
  spec and only deletes the runtime variables.
- **Single group or not (#77).** Two places decide whether a round runs in the change worktree.
  `schedule` (`lib/plan.mjs`) counts the wave-1 groups that the apply round did not freeze.
  `planDispatch` (`lib/dispatch.mjs`) counts every wave-1 group and places a task in
  `<change>--group-<n>` when there is more than one. In a round after a verify `FAIL`, the
  schedule says `single: true` and the implementer goes to a group worktree that no step made.
  The tree guard takes its targets from `planDispatch` too (`lib/guard.mjs` `targetsOf`).
- **The empty group merge (#76).** `mergeGroup` (`lib/groups.mjs`) writes the merge of a group
  with no commits with `git commit-tree HEAD^{tree} -p HEAD -p <tip>`. When the tip equals HEAD,
  git drops the second parent. `groupState` reads only `git log --merges`, so the group stays
  `pending`.
- **The tree guard (#67).** `foreignReason` (`lib/guard.mjs`) accepts a move as `foreign` only for
  new commits in another active change's worktree that its records name, or while its records
  advanced, and for a fast-forward of a protected branch in the main checkout. An uncommitted
  edit in another change's worktree, a move in a worktree of no change and a removed worktree
  fail the round. In a usage project five changes needed one to three deviations each, and two
  parallel changes stopped each other.
- **The test of a file (#68).** `isTestOf` (`lib/review-state.mjs`) strips one `.spec`/`.test`
  marker or a `test_` prefix and compares the bare names. `Name.variant.spec.tsx` is not a test of
  `Name.tsx`.

## Approaches

- **#78.** Picked: `test/env.mjs` makes one temp dir per process, points the temp variables at it
  and removes it on exit; no spec changes. Rejected for now: a `tempDir(t, prefix)` helper in
  every spec; 88 files change for the same result.
- **#77.** Picked: one rule for "single group" in `lib/plan.mjs`, used by `schedule` and
  `planDispatch`; the guard gets the right target through `planDispatch`. Rejected: the round
  creates the group worktree that the prompt names; it hides the two rules instead of removing
  one.
- **#76.** Picked: an empty commit on the group branch first, then a merge with two parents.
  Rejected: count a commit by its merge subject whatever its parents; the history keeps a merge
  with one parent, and every reader of `--merges` must learn the exception.
- **#67.** The issue's options: (1) every move in another worktree is `foreign`; (2) watch only
  the main checkout and this change's own worktrees; (3) fail an edit in another change's
  worktree only when the path is one the round's tasks name. The developer picked **1 and 3
  together**.
- **#68.** Picked: the issue's pattern. No other approach was weighed.

## Decisions

The developer's:

- **#67 is options 1 and 3 together.** A move in a watched checkout other than the main checkout
  and this change's own group worktrees is `foreign`: a commit, an uncommitted edit, a branch
  switch or a rewind, the removal of the worktree, in the worktree of another change, archived
  or not, or of no change. The exception: when the move touches a path that the round's
  dispatches name in their tasks' Files, it fails the round. Cost accepted: a parallel change that
  edits the same file in the same round stops it; a stray write of our dispatch to a path its
  tasks do not name passes as `foreign`.

The designer's calls:

- **#67, the paths of a move.** The paths are the files the new commits changed (`git diff
  --name-only` from the snapshot's HEAD to the new HEAD), and the paths of the `git status` lines
  that differ between snapshot and compare. A removed worktree has no paths and is `foreign`.
- **#67, the round's paths.** A task dispatch names its task's Files. A group dispatch
  (`merge-review`, `fix` or `re-review` with `--group`) names the Files of the group's tasks. A
  dispatch with no task (`final-review`, `sweep`, a fix after the final review, `investigate`)
  names the Files of every task of the plan. The match is the one verify uses for the Files
  (`lib/plan.mjs` `taskMatchers`).
- **#67, what stays.** The main checkout keeps today's rule: only a fast-forward of a protected
  branch is `foreign`. The records proof of another change stays: when that change's records name
  every new commit, the commits are `foreign` even on a path of the round. A snapshot with no
  branch recorded fails every move, as today. The guard's report names the reason of each
  `foreign` move and, for a failed one, the paths of the round it touched.
- **#77, the frozen groups.** `planDispatch` reads the groups the open apply round froze from the
  change's records, as `schedule` does (`applyRound(...).frozen`).
- **#76, when.** The empty commit is made only when the group's tip equals HEAD. Its subject is
  `chore(adf): group <n> of <change> has no commits`, and it is made with `git commit-tree`, so no
  hook runs. The result keeps `empty: true`, and the empty range needs no merge review. A change
  in flight with a one-parent merge heals on a rerun of `group-merge`: the tip no longer equals
  HEAD, so the merge gets two parents. This holds while the group branch exists. After
  `group-finish` removed the branch, the rerun throws `branch … does not exist`; the flow heals
  with `group-add`, then `group-merge` (`apply-status` shows the group pending and startable).
- **#68, the pattern.** A test of `file` matches `^<bare>(\.[\w-]+)*[._-](test|spec)$`, the bare
  name escaped, next to the `test_<bare>` form.
- **#78, the variables.** `TMPDIR`, `TMP` and `TEMP` point at the dir, so `os.tmpdir()` finds it on
  every platform and child processes inherit it. A spec under `test/` checks it, and the `npm
  test` glob takes `test/__tests__/*.spec.mjs`.
- **Version.** Only the core `adf` changes. Its version equals the package version and stays
  0.22.0 until the release. The entries go under `## [Unreleased]` in `CHANGELOG.md`.

## Non-goals

- The `tempDir` helper and the cleanup inside each spec (#78, long term).
- A separate setting for the guard; the rule has no switch.
- The other bug groups, ordered after this one: extra rounds (#69, #70, #75, #32 with #11),
  verify signal (#73, #50, #30), retro signals (#72, #71, #74), and the review mode setting last.

## Steps

1. #78: `test/env.mjs` and its spec, first, so that the later steps run on a clean `$TMPDIR`.
2. #68: `isTestOf` and its spec.
3. #76: `mergeGroup` and its spec, also the rerun on a one-parent merge.
4. #77: one single-group rule in `lib/plan.mjs`, used by `schedule` and `planDispatch`; specs for
   the round after a verify `FAIL`, for the dispatch and the guard targets.
5. #67: the guard rule and its specs, one per case of the issue and one for a move on a path of
   the round; `docs/guide/cycle/apply.md` and the comment at the top of `lib/guard.mjs` say the
   new rule.
6. `CHANGELOG.md` entries under `## [Unreleased]`; the `## Result` section of this record.

Every step ends with `npm test` green.

## Result

Built on the branch `fix/29-flow-blockers`. Nothing is released.

### What each defect became

- **#78, the suite's temp files.** The suite keeps its temp files in one dir per process and removes
  it on exit. `TMPDIR`, `TMP` and `TEMP` point at it. Commit `a0e447d`.
- **#68, a variant test.** A fix that changes `Name.variant.spec.tsx` counts as a test of
  `Name.tsx`. Commit `9119bf3`.
- **#76, a group with no commits.** The group's branch gets one empty commit when it is still at the
  change branch's HEAD, so its merge has two parents. A group counts as empty when it contributed
  nothing. Commits `2d8ee6e`, `2112a3d`.
- **#77, one single-group rule.** The schedule, the dispatch and the guard targets use one rule for
  a round with one group. Commit `b2c6506`.
- **#67, the tree guard.** A move in another worktree is `foreign` and fails the round only on a
  path of the round. The guard reads git paths unquoted and fails a worktree it cannot read.
  Commits `1ccf5f9`, `f24d767`.

### Checks run

`npm test` runs the unit tests, `check-lessons`, `check-release` and `check-guide`. All pass, with
the 5 expected skips, after each step and after the final fix wave. The diff against `main` holds no
host path and no usage project name.

### Decided during the build

- R1 (replaces plan ruling 8): `empty` means the group contributed nothing. The tip's tree equals
  the tree of the merge base of the first parent and the tip. One predicate, `contributedNothing`,
  serves the fresh merge and the rerun, and both reads must be non-null. The old predicate skipped
  the merge review of a conflict resolved by dropping all of the group's work.
- R2 (Task 5 fix round, replaces ruling 7's quote stripping): the guard reads git paths with `-z`
  and `core.quotePath=false`, so a non-ASCII or quoted path matches. A status recorded in the old
  form fails the move. `snapshot` requires `paths`. A worktree still on disk that git cannot read
  fails; only a removed one is gone. The commit diff uses `--no-renames`, so a committed rename
  gives both paths. The records proof no longer needs the status unchanged.
- Deferred: the temp dir stays after SIGINT and SIGTERM (#78). "Wave 1 and not frozen" is written in
  two places; the behaviour cannot drift. `metrics-records.mjs` `readCompliance` ignores frozen
  groups (metrics only; iteration 32 or later). The records proof does not excuse a status entry
  that its named commit removed (inside the accepted cost of #67).
