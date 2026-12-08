<!-- sources:
- plugins/adf/skills/apply/**
- plugins/adf/scripts/apply-status.mjs
- plugins/adf/scripts/dispatch.mjs
- plugins/adf/scripts/guard.mjs
- plugins/adf/scripts/lib/apply-status.mjs
- plugins/adf/scripts/lib/dispatch.mjs
- plugins/adf/scripts/lib/groups.mjs
- plugins/adf/scripts/lib/guard.mjs
- plugins/adf/scripts/lib/review-mode.mjs
- plugins/adf/schema/instructions/apply.md
- plugins/adf/scripts/preflight.mjs
- plugins/adf/scripts/lib/reply.mjs
- plugins/adf/scripts/lib/loop.mjs
- plugins/adf/scripts/lib/tasks.mjs
-->

# /adf:apply

`/adf:apply` implements the plan of a change. It runs `plan.md` task group by task group with subagents, in the worktree of the change. It writes no artifact.

## What it takes

The change name, optional. Without it, the command uses the change named in the conversation, or else the active change.

The command refuses, and changes nothing, in these cases:

- The Superpowers skills are missing.
- The change root that the command resolves is the main checkout, or its branch is unnamed or protected.
- The plan is missing. The message sends you to `/adf:propose <name>`.
- The plan names a file or symbol that the tree does not hold. Correct `plan.md` first.
- An open item of `tasks.md` has no plan task, for example after an update of the change. Revise `plan.md` first.
- Every task is complete. The message sends you to `/adf:verify`.
- Every task is complete and `verify.md` says `Verdict: FAIL`. Open an apply round with `plan.mjs reopen`.

The preflight refuses a plan that names a path or a symbol that is in the worktree but not at the fork point of the change's base, and that the change did not make. For an untracked file or a local edit, the plan needs no edit: commit the file on the change branch, merge the base into the change branch, or remove the file from the worktree.

## What it asks

The command asks only in these cases:

- A task is ambiguous or a requirement is unclear.
- The work shows that an artifact is wrong. The command names the artifact and suggests the update.
- A task needs a file outside its `**Files:**` block, for a reason the apply rules do not cover.

It stops and reports in these cases:

- A blocker or an error.
- A refused tree guard or a blocked group.
- An open reuse-sweep finding.
- A suite failure that does not also fail on the base branch.

## What it does

1. Provision the worktree with the hooks of the project's plugins.
2. Show the progress: the tasks complete, the tasks remaining, and the test-first tasks.
3. Dispatch an implementer for each task, into the worktree of its task group, and in review mode `per-task` its reviewers. The main session never implements a task. Each implementer and fixer prompt quotes the commands of the key `checks` in `adf/settings.json`, so the agent runs the project's own commands. The review of a task answers each acceptance item of the plan with the test that exercises it, and a script checks each test it names. An item with no test is a finding: one for the fix loop in a test-first task, a deferred minor one in another. A fix states, for each open finding of a review (an `F<n>`), its defect class and every place of that class, and fixes each place in the task's files. A place outside them comes back as a concern. The re-review checks every place and repeats the search; a place the fix missed keeps the finding open, and the next fix sees it.
4. Tick each task when its review loop is clean. In review mode `final-only`, a task is ticked on its implementer's result, done with a passing test run. A task with no code whose check only you can run, such as a bench pass, is ticked on the file that records your result.
5. Merge each group when every task of it is complete. A scoped review checks the merge, unless the group committed nothing, or it has one task whose review loop is clean and no merge conflict needed a resolver. A merge review that ran must leave its loop clean, even when the merge needed none. In review mode `final-only`, no merge review runs.
6. Run the final review, the reuse sweep and the whole suite. In review mode `final-only`, the final review gets every task with its files and acceptance items, the concerns of the implementers and the test-first proofs. It answers each acceptance item with a test. Apply is complete only once the final review's loop is clean.

A blocked group keeps its worktree and pauses apply. Independent groups continue.

The tree guard checks after each round of dispatches that no other checkout moved. Apply stops for a move in the main checkout, for a move in a worktree of this change, and for a move on a file that the round's tasks name. The guard reports every other move as `foreign` and does not stop: a commit, an uncommitted edit, a branch switch, a rewind or a removed worktree, in the worktree of another change or of no change. Commits that the records of the other change name are `foreign` even on a file of the round. In the main checkout, only a fast-forward of a protected branch, such as a `git pull`, is `foreign`. For a move that stops apply, the report names the files of the round that it touched.

## Review mode

The key `reviewMode` in `adf/settings.json` sets how apply reviews the code: `per-task` or `final-only`. Null reads as `per-task`. The first apply of a change reads the key once and records the mode in the ledger of the change. A later edit of the key does not move a change in flight. A change whose apply started before the key existed runs `per-task`.

In `final-only`, apply dispatches the implementer of each task and no task review. It ticks a task on the implementer's result. The scripts refuse a task review or a merge review.

In `final-only`, when `testFirstShares` in `adf/settings.json` is a list, the tick of a test-first task runs the test-first proof: the new test must fail without the code of the task. A false proof does not stop the tick. The final review gets the result.

In `final-only`, the final review gets every task of the plan, or of the apply round, with its files and acceptance items, the concerns of the implementers and the test-first proofs. It answers each acceptance item with the test that exercises it. An item with no test is a finding of its task. A proof that shows a new test passes without the code of its task is a `critical` finding. The reviewer runs the proof of each test-first task that the flow did not prove: when `testFirstShares` is null, or when the proof of the flow stopped with an error. The fix loop of the final review runs as in `per-task`.

## What it writes and commits

| Where | What |
|---|---|
| the change worktree | The code of the tasks, committed by the implementers. |
| `adf/changes/<name>/tasks.md` | One tick per task, committed as `chore(adf): tick <item> of <name>`. |
| `adf/changes/<name>/plan.md` | An "Added during apply" line for each file that no task names. |
| `adf/changes/<name>/.apply-test-record.md` | The whole-suite record, committed as `docs(adf): record the whole-suite run of <name>`. This is the last commit. |
| `.superpowers/sdd/<name>/ledger.jsonl` | The judgements of the run: deviations, debt, rulings and handoffs. |

The command pushes the change branch through the forge plugin after each group merge and after the suite record. With no forge plugin, nothing is pushed. This is not an error.

When the project has no `wholeSuiteCommand` in `adf/settings.json`, the command finds one with you and records it.

When the whole suite fails, the command runs it again on the base branch after the main run, to find the failures that are not new. When `adf/settings.json` has a `failedTestsCommand` with `{tests}`, the command runs only the failed tests on the base.

The command waits for the whole suite in the foreground, for up to 10 minutes. A longer suite runs in the background, and the command waits for it with `suite.mjs wait`, which returns the result as soon as the run ends. Each run writes a marker, `.superpowers/sdd/<name>/suite/run.json`, and the report refuses until the marker of the recorded run says done. The command never schedules a wakeup, so a headless session ends when its work ends.

## How it resumes

Run `/adf:apply` again. A script reads the state again from the Execution Graph in `plan.md`, from git, from `tasks.md` and from the ledger. Ticked tasks and merged groups stay done.

After a `FAIL` from `/adf:verify` that needs a code change, open an apply round:

1. Write the text of the fix task into a file. The task text carries a `**Defect class:**` field: one sentence of the class, then one item per place, each a backticked `path:line` that the task's Files cover.
2. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/plan.mjs" reopen --change <name> --title "<the fix>" --task-file <file>`.
3. Run `/adf:apply`.
4. Run `/adf:verify` again.

`plan.mjs reopen` appends the task to `tasks.md` and `plan.md`, and commits both files.

The groups merged before the round do not count. So a round with one group of its own runs its tasks in the change worktree.

The Codex form of each command is in [the Codex page](../getting-started/codex.md).
