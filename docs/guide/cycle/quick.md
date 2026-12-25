<!-- sources:
- plugins/adf/skills/quick/**
- plugins/adf/scripts/quick.mjs
- plugins/adf/scripts/lib/quick.mjs
- plugins/adf/schema/quick/**
- plugins/adf/schema/quick-estimate.schema.json
- plugins/adf/schema/prompts/quick-estimate.md
-->

# /adf:quick

`/adf:quick` fixes a small defect in one short cycle. It makes a branch and a worktree, writes one short file, runs the affected tests, reviews once and ends the change. For the full cycle, see [The main cycle](README.md).

## What it is for

Use it for a small, local fix. The fix can restore specified behaviour. It can also change behaviour a little, and then it updates the specs.

It is not for a feature or a larger change of behaviour. A quick change writes no proposal, no tasks, no plan and no verify record. It never writes `adf/specs/` itself. It can write [a delta spec](#the-delta-spec). When the change does not fit the limits below, take [/adf:propose](propose.md).

The command takes one path and has no flags.

## How to start

The command takes one of these inputs.

| Input | Meaning |
|---|---|
| tracker keys and a phrase | The command works on the issues that the keys name and on the defect that the phrase describes. |
| a change name in kebab-case | The command resumes that change when it is in flight. |
| `list` | The command lists the quick changes in flight. |
| nothing | The command asks: which defect? You name a key, describe it in a phrase, or answer none. |

With none, the command gathers the open bugs. The tracker adds its open bugs when its plugin provides the `bugs` operation. The debt store adds each open entry of class `defect`. See [the tracker role](../extension-points/contract/tracker.md). The change name is `bugs-<YYYYMMDD>-<HHMM>`, in local time.

With a phrase, the change name comes from the phrase. With keys only, it comes from the keys in lower case. The command says the name.

## The context choice

With keys or a phrase, the command asks once whether to gather the context. The context is the tracker search and the debt store. On a yes, it searches with the keys and the phrase. On a no, it uses the keys alone. On a no with a phrase and no keys, it gathers nothing and goes on to the branch.

When the tracker is degraded, the command asks you to fix it, or for a reason to go on without it. A reason lets the run take debt entries only.

## The estimate and the selection

The command filters the candidates before it makes a branch. It excludes these:

- a tracker epic or a tracker story;
- a debt entry that is not a defect;
- a debt entry anchored in more than three files.

It never excludes a key that you named. It flags that item as too large, and you decide. A debt entry whose `Tracker` key you named mirrors that issue. The filter never excludes it either. It flags the entry to be taken with the issue, so that the end of the change resolves it. When no candidate is left, it offers `/adf:propose` and stops.

Then one read-only agent, `quick-estimate`, estimates every candidate. For each one it names the files of the fix and says whether the fix changes behaviour. It gives a `fit`: `quick` or `propose`. For a tracker issue it also gives a verdict: `current`, `corrected` or `obsolete`. A `corrected` verdict lists each correction as one text. The start comment names each one once. It may also suggest the commit type of the fix. A script checks the reply. The agent gets one retry. After a second refusal, the candidates go to `/adf:propose`.

The command shows each item with its `fit`, its reason and its files. You select the items to take. An item with `fit` `propose` goes to `/adf:propose`. This command never takes it. A small behaviour change can be `quick`: the agent marks it, and its reason names the change.

## The branch, the worktree and the Draft

The command asks one question for the base and the branch name. A quick task can be a fix or another small patch, so the command does not choose a type by itself. The type comes from the prefix of the change name, or it is `fix` when every tracker issue that the task takes is a bug. With neither, the command asks you for the type. It shows the type that the estimate suggests, when there is one. See [Worktrees](../concepts/worktrees.md). It then makes the branch and the worktree, as [/adf:propose](propose.md) does. When the scope holds a tracker item, it starts the issue after your yes.

The command writes `quick.md` and commits the change directory. It then opens a Draft merge request through the forge plugin. Without a forge plugin, it opens none.

## quick.md

`quick.md` is the main file of the change, in `adf/changes/<name>/`. It has four sections:

| Section | Content |
|---|---|
| `## Goal` | One or two sentences: what is wrong and what the change achieves. |
| `## Scope` | What the change covers and leaves out. It names each key or debt id it takes. Its line `**Behaviour:**` says `unchanged` or `changed`. |
| `## Plan` | One to three numbered steps. Each step has a `**Files:**` line, an action and a check. |
| `## Summary` | Empty at first. The end of the change fills it. |

The `quick-plan` gate refuses a plan of more than three steps and a step with no file. The session then writes the code of each step and commits each step as one commit.

## The delta spec

A quick change writes a delta spec, `adf/changes/<name>/specs/<capability>/spec.md`, in two cases:

- **The fix changes behaviour.** The delta spec is required and states the new behaviour. The session tells you what changes and asks for your yes before it writes the code. It records your yes in the ledger.
- **The fix shows a gap in the main specs.** A scenario or a requirement is missing for behaviour that is already intended. The session names its evidence in `## Scope`.

In every other case there is no delta spec. The end of the change merges the delta spec into `adf/specs/`.

The `quick-behaviour` gate reads the `**Behaviour:**` line of `quick.md`. It refuses a missing line and a line in another form. With `changed`, it refuses a change with no delta spec or without your yes. The `quick-specs` gate holds the delta spec to these limits:

- The capability is already in `adf/specs/`.
- `ADDED` holds a new requirement.
- `MODIFIED` holds the whole requirement. With the behaviour changed, its text and its scenarios can change. With the behaviour unchanged, it only adds scenarios.
- `REMOVED` and `RENAMED` are refused.
- The delta spec touches at most three requirements, over all capabilities.

The gates `specs-validate`, `specs-against-main` and `specs-base` also check it, as in the full cycle. No script can see that an `ADDED` requirement states new behaviour, or that the code changes behaviour under `unchanged`. The session judges that.

A behaviour change outside these limits goes to `/adf:propose`. A gap outside them goes to the debt store at the end of the change. Write the delta spec before the review. The `check` step refuses a delta spec that changed after it.

## The affected tests

After the code, the command runs the affected tests. It reads one command from the key `affectedTestsCommand` of `adf/settings.json`. It runs the command in the worktree on the files that the change changed. It leaves out the change directory, `adf/settings.json` and the files under `.superpowers/`. `{files}` in the command stands for those paths. An example command for vitest is `npx vitest related --run --passWithNoTests {files}`. The run goes into a record, `quick/tests.json`, under the change's state directory.

When the packages of the project each run their own tests, the key holds a map of directories to commands. This example is for a server with Jest and a client with Vitest:

```json
{
  "apps/server": "npx jest --passWithNoTests --findRelatedTests {files}",
  "apps/client": "npx vitest related --run --passWithNoTests {files}",
  "packages/*": "npm test"
}
```

- Each command runs in its own directory, on the changed files under it. The paths are relative to the directory.
- `*` stands for one directory name. The command then runs once in each package that changed.
- `"."` takes the files that no other entry takes.
- When two entries match a file, the more exact one takes it.

All the commands run, also after one fails. The result names the changed files that no entry takes. The session proposes an entry for them when they are code. The result also names the packages that depend on a changed one and whose tests did not run. It looks at the directories of the map and at the `workspaces` of the root `package.json`, so a project without `package.json` gets no such list. When no entry takes any changed file, no test runs, and the review record says so.

- With no changed file, no test runs.
- With no command, the command waits. The session reads your test runner and proposes one command. On your yes, `settings.mjs set` records the command and commits the settings alone. On a no, no affected tests run.
- After a failure, the session fixes the code and runs the tests again.

For the other settings, see [Host files](../concepts/host-files.md).

## The one review

A quick change has one review round. The session dispatches the reviewer and fixes each blocking finding itself. It commits each fix and records it. No second round re-reviews the fixes. After the last fix, the affected tests run again. When they fail, the session fixes the failure. It then starts a fresh review run with one new round. The `--fresh` option discards the stored round. When the branch has no change to review, the record says so. A finding that needs a second round goes to `/adf:propose`. For the rules of the round, see [/adf:review](review.md).

## The end

The session writes `## Summary`: what was wrong, what changed, the tests run and the result of the review. It leaves the summary uncommitted, because the end commits it with the move. It then runs the archive preflight (`preflight.mjs --phase archive`) and the steps of [/adf:archive](archive.md) one at a time. The `merge` step merges the delta spec. With no delta spec it is skipped, with the reason `quick task`. The step `merge-local` asks you first.

The command pushes nothing itself. At the end it shows a report. It tells you to run `/adf:land <name>` after the merge request is merged.

## Resume and list

Run `/adf:quick <name>` again to resume. The command finds the first open step from the ledger, the status of `quick.md`, the review record and the commits of the branch. When the end is under way, it resumes at the end. When the name is a change of the full cycle, the command names the next command of that cycle and stops.

Run `/adf:quick list` to see the quick changes in flight. Each line shows the root and the branch.

## The metrics record

The metrics record of a quick change has the key `cycle` with the value `quick`. See [Metrics](../concepts/metrics.md). Its phases are `gather`, `estimate`, `code`, `tests`, `review` and `end`.

## When it stops

The command stops and offers `/adf:propose` in these cases:

- The behaviour change does not fit the limits of [the delta spec](#the-delta-spec), or you do not approve it.
- The plan needs a fourth step.
- No candidate fits a quick task.

The branch and `quick.md` stay. You keep them or remove them.

Not checked: how the reviewer's findings and the dispositions are worded in the review record. This page describes the flow only.
