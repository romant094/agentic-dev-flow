<!-- sources:
- plugins/adf/skills/archive/**
- plugins/adf/scripts/archive.mjs
- plugins/adf/scripts/lib/archive.mjs
- plugins/adf/scripts/lib/mr-links.mjs
- plugins/adf/schema/instructions/archive.md
-->

# /adf:archive

`/adf:archive` takes a reviewed change to its end. It merges the delta specs into the main specs. It places every recorded finding and debt. It moves the change into the archive.

It also ingests what the change taught. It finalizes the merge request. It removes the worktree.

## What it takes

The change name, optional. Add `--no-ci` to push the merge request with no CI run.

The preflight refuses, and writes nothing, in these cases:

- `review.md` is not done. Run `/adf:review`. For a quick change, the preflight looks for `review.md` itself, and you run `/adf:quick`.
- A file outside the change directory has uncommitted changes, untracked files included. Archive commits only what it writes. You commit, move or discard these files first. This check applies only before archive starts. A run that resumes skips it.

The `check` step accepts a `PASS` record only. A `BLOCKED` record is refused. It also refuses when a commit after the reviewed commit touches a file other than `review.md`. The code changed since the review: run `/adf:review` again. For a quick change, the refusal names `/adf:quick` in place of `/adf:review`. The one way past a blocking finding is your ruling with a reason at review.

## The steps

A script runs each step. The steps run in this order, one at a time.

| Step | What it does |
|---|---|
| `check` | Reads the review record and the spec base. Shows the warnings. |
| `placements` | Puts every unplaced debt, finding and deviation into a store. |
| `merge` | Merges the delta specs into `adf/specs/`. |
| `move` | Moves the change to `adf/changes/archive/<date>-<name>/`. |
| `commit-specs` | Commits the move and the merged specs. |
| `ingest` | Dispatches an agent to update the knowledge base. |
| `commit-memory` | Commits the knowledge base and debt changes. |
| `metrics` | Writes `metrics.json` in the archived change. Skipped when the registry key `metrics.enabled` is `false`: no record, no price fetch. |
| `commit-metrics` | Commits the metrics. With metrics off, commits only the ledger copy, or is skipped when that copy is current. |
| `mr` | Finalizes the merge request. |
| `merge-local` | Merges locally. Runs only when no forge plugin is enabled. |
| `remove` | Removes the worktree. The branch stays. |

The command ends with a report. It names each step that is not finished and the next step to run. When the scope holds a tracker issue, a complete archive names `/adf:land <change>` as the next step. See [the tracker role](../extension-points/contract/tracker.md) and, for the full cycle with `land`, [the extension points](../extension-points/README.md).

## What it asks

- Whether to archive anyway, at `check`, when the change is incomplete. The warnings name the artifacts not done and the unchecked tasks.
- Where each unplaced item goes, at `placements`. The command proposes a destination for each item. The destinations are the product debt store, the ADF debt records, a follow-up change, or an acceptance with your decision. An acceptance needs your explicit yes.
- Nothing at `merge`, except that it shows you the merge preview first. There is no way to archive without the merge.
- Your yes before a local merge, when no forge plugin is enabled.

The command never merges a merge request. You merge it.

The command never runs `git config` to set a value. When a step needs a value that is not set, for example a git author name for the log entry of the ingest, the step stops and shows the refusal. You set the value, then run `/adf:archive` again.

## A quick change

A quick change ends in the same steps. Its `check` step also needs text under `## Summary` in `quick.md`. When the change has a delta spec, `check` also needs it committed, inside the rules of [/adf:quick](quick.md#the-delta-spec) and with its spec base. A change of behaviour also needs a delta spec and your recorded yes. The `merge` step merges the delta spec. With no delta spec it is skipped, with the reason `quick task`. The `placements` step runs as usual and resolves the debt the change took. The `mr` body comes from the goal, the summary and the plan. Its test section comes from the check lines of the plan and from the record of the affected tests.

## The merge step

The command writes the Purpose of a new capability from `proposal.md`. It needs at least 50 characters.

A conflict is a requirement whose main-spec text changed since the base. One `spec-merge <capability>` agent for each conflicting capability proposes a resolution. The script checks each reply.

Not checked: whether the instructions make you approve a resolution. They say only that a stale delta can be rebased with you instead.

## What it writes and commits

| Commit message | Content |
|---|---|
| `docs(specs): archive <name>` | The old and the new change directory, and the merged main specs. |
| `docs(memory): ingest what <name> taught` | The knowledge-base edits and the debt placements. No commit when nothing changed. |
| `chore(metrics): record <name>` | The metrics record and the ledger copy. No commit when nothing changed. |
| `chore(archive): copy the ledger of <name>` | With metrics off: the ledger copy only. No commit when nothing changed. |

Each commit step stages only its own paths. A step refuses when another uncommitted file is in those places. Then you commit, move or discard that file, and run the step again.

The `mr` step writes the body of the merge request from the scenarios and the evidence in `verify.md`. Do not write the keys of the scope in the body. `mr-input` lists them as `links`, and the core builds them from `scope.json`. The `mr` step passes the links to the forge. The final description shows them once, above the body. The `mr` step refuses, and sends nothing, when a key of the scope is in neither the body nor the links. With a forge plugin, it takes the request out of draft and pushes. The `remove` step refuses a worktree with uncommitted changes.

## How it resumes

A script keeps the state of each step in `.superpowers/sdd/<name>/archive/state.json` in the main checkout. This file outlives the move and the worktree.

Run `/adf:archive` again. The command asks for the next step and resumes at the first step that is not settled.

- A `done` or `skipped` step never runs again.
- A `failed` or `degraded` step runs again.
- A step runs only after the step before it settles.
- A failed step shows its refusal. Fix the cause, then run the command again.
- A `degraded` `metrics` step does not stop archive.
- With metrics off, the report says that no record was written. See [Metrics](../concepts/metrics.md).
- The `ingest` step stops after a second refused reply. Only a developer reset ends the stop.
- After `remove`, the worktree is gone. Run `/adf:archive <name>` from the main checkout to see the report.

The Codex form of each command is in [the Codex page](../getting-started/codex.md).
