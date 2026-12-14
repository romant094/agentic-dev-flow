<!-- sources:
- plugins/adf/contract/metrics-format.md
- plugins/adf/scripts/metrics.mjs
- plugins/adf/scripts/lib/prices.mjs
- plugins/adf/scripts/lib/registry.mjs
- plugins/adf/scripts/lib/retro.mjs
- plugins/adf/scripts/lib/window.mjs
- plugins/adf/scripts/lib/attempts.mjs
- plugins/adf/scripts/lib/transcripts.mjs
-->

# Metrics

The flow measures how each change ran. The measure is one record for each change. A script builds the record, and the retrospective reads the records. The Codex form of each command is in [the Codex page](../getting-started/codex.md).

## What the flow collects, and the switch

**What is collected.** Token counts, times, review rounds and dispatches of each change. A script reads them from three sources: the records of the change in `.superpowers/sdd/`, git, and the local session transcripts of the agent.

**Where it is kept.** In the repository. The record is `metrics.json` in the archived change, and the price table is in `.adf/prices/`. The project commits both.

**A refused reply.** When an agent replies in prose and writes no reply file, its refusal in `.superpowers/sdd/<change>/attempts.jsonl` keeps `prose`: the turns of the agent's last run, the turn ceiling of its level, the stop reason, and the last 20 lines of its text, at most 2,000 characters. A script reads them from the agent's own transcript. The log is git-ignored. With metrics on, `/adf:archive` commits a copy of the log beside the record, so the text is pushed with the archive. In that copy, a script replaces the machine paths: a checkout becomes `.`, its transcript key `<key>`, the home directory `~`, and a transcript directory outside the home `<projects>`. With metrics off, no copy is made, and the text goes away with the worktree. The retrospective reads that copy and sends the text to its agent. A finding that quotes it leaves the project only after your yes at the `file` step.

**What leaves the machine.** Only one request: the fetch of the public model price page. The record itself goes nowhere.

**Why to keep it on.** The retrospective reads the records. With them, it finds the stages that cost much and catch nothing, and it names them as removal candidates.

The registry key `metrics.enabled` is the switch. `/adf:init` asks for it, with yes as the default. A registry without the key has metrics on, so a project set up before the switch needs no migration. `metrics.mjs switch` reads the switch, and `metrics.mjs switch --set false` turns it off.

With metrics off:

- `/adf:archive` skips its `metrics` step. It writes no record and fetches no price page, and its report says so. The `commit-metrics` step commits only the ledger copy of the change, or it is skipped when that copy is current.
- `/adf:quick` runs the same archive steps, so it writes no record either.
- `/adf:retro` says that the window has no records. A record written before the switch was turned off still counts.

## The metrics record

`/adf:archive` writes `metrics.json` in the directory of the change, in its `metrics` step, and commits it in its `commit-metrics` step. `metrics.mjs extract` builds the record from three sources:

- the records of the change in `.superpowers/sdd/`;
- the session transcripts of the agent;
- git.

The schema `schema/metrics.schema.json` checks the record. The script does not write a record that fails the schema. A `degraded` `metrics` step does not stop `/adf:archive`.

The rules of the record:

- It holds token counts, never prices.
- A value that the flow could not read is `null`, never `0`. The key `sources.coverage` names each group of the record as `"record"` or as `{ "none": "<reason>" }`.
- The git figures come from the commits between the merge base and `HEAD` of the change branch. The working tree is not read.
- A reason names the checkout as `.` and the home directory as `~`.
- One session can run several changes through dispatched agents. Then the record of a change counts only the agents that worked on that change, and the turns of the session made while they ran. The record finds these agents by the branch or the worktree of the change. When it cannot find them, every transcript group is `null`, and its coverage entry names the shared session. The retrospective also leaves out the transcript figures of an older record that counted a shared session whole.

The key `cycle` names the cycle of the change: `full`, `quick` or `deps`. A record without `cycle` is a full change. For a quick change, `timing.tasks` counts the numbered steps of `quick.md`. The groups `verify` and `impl` are `null`, and their coverage entries read `quick task: no verify` and `quick task: no impl`. The phases of a quick change are `gather`, `estimate`, `code`, `tests`, `review` and `end`.

A dependency audit (`/adf:deps-audit`) has the cycle `deps`. Its `timing.tasks` is `null`, because it has no plan steps. Its `verify` and `impl` groups are `null`, and their coverage entries read `dependency audit: no verify` and `dependency audit: no impl`.

The key `reviewMode` names the review mode the change's first apply recorded: `per-task` or `final-only`. The record of a full change without it reads as `per-task`. A quick change has no review mode: the input of the retrospective gives it null. For a `final-only` change, `efficiency.roundsPerTask` is `null`.

The record has these groups:

| Group | Holds |
|---|---|
| `dispatches` | One entry for each dispatched agent: its name, role, level, model, turns, tokens and active minutes. |
| `tokens` | The totals, and the buckets by actor, phase, model, level and day. |
| `timing` | The time between propose and extract, the active minutes, and the minutes for each task. |
| `autonomy` | How often the developer wrote, answered a question or cleared the session. |
| `replies`, `impl` | How many replies of each role were valid, retried or stopped, and the status of the implementers. |
| `tests` | The runs of the test suite. Optional `suiteRun`: the duration of the last whole-suite run, and the idle time from its end to the first read of its result. |
| `findings`, `review`, `verify` | The findings of each review layer, and the verdicts of review and verify. |
| `ledger`, `isolation`, `compliance` | The ledger counts, the files and worktrees outside the change, and the plan rules that were performed: a wave-1 group counts as performed when a group dispatch ran for it or its merge commit is on the change branch. |
| `maintainability` | The lines changed, by file and by capability. |

For every field, see `plugins/adf/contract/metrics-format.md`. The record reads transcripts for Claude Code only. For a change that ran in Codex, every transcript group is `null`, and its coverage entry says so.

## Prices

The record holds tokens only. The flow computes the cost when someone reads the record, from a dated price table in the project:

- The files are `.adf/prices/<YYYY-MM-DD>.json`. The project commits them.
- A file holds the rates of each model from its date on. `/adf:archive` adds a file only when the prices changed.
- The cost of a response uses the file that was in force on the UTC day of the response.

The core fetches the rates from a pricing page. The registry key `metrics.pricesUrl` sets the page. Without it, the core uses the default pricing page of the runtime. `/adf:init` does not ask for the URL. See [the registry](registry.md).

`metrics.mjs prices fetch` fetches the page by hand. A failed fetch keeps the last file. With no file at all, the fetch refuses. `metrics.mjs cost --file <record>` prices a record, and lists the models that it could not price.

## The retrospective's numbers

`/adf:retro` reads the metrics records of the changes in its window. It reports the quick changes and the dependency audits as their own groups. Their aggregates stay out of the full aggregates. A script computes every number of the report. The agent that reasons over the numbers writes none of them: each figure it cites is a key that the script computed. The `window` step shows how many of the changes have a metrics record. Each change lists its refused prose replies, and two keys count them: `changes.<name>.refusals.prose` and `changes.<name>.refusals.atCeiling`.

Two signals of each change point the agent to defects. `lateCaught` counts what a later stage caught after every task review passed: the review stage's findings, the failed verify checks and each fix task of an apply round. `prematureDone` counts work claimed done too early: a `DONE` reply that its task review sent back, an apply round whose verify `FAIL` repeats a check of the round before, and a review round that finds the file of a fixed finding again. A script computes both from the metrics record and three files of the archived change: `attempts.jsonl`, `ledger.jsonl` and `review.md`. With no `attempts.jsonl`, neither signal has a value. `prematureDone` names a gap in its `gaps`: an absent or unparsable `ledger.jsonl`, an absent `review.md`, or a `review.md` with no Round column. `lateCaught` names an absent or unparsable `ledger.jsonl` in its `ledger`, after its gate passes. Each signal counts the other sources. For a `final-only` change, `lateCaught` counts after the final review passed, and `prematureDone` has no value.

A fix commit after a merge counts against the change when it touches a file the change touched. The excluded files never link. A file of `sharedFiles` does not link either, but it still counts in the diff size. A change that touched only such files gets no fix. The sidecar lists the fixes it did not count in `sharedOnly`, and each counted fix's files in `fixLinks`. When the key differs from the previous window's, the two fix metrics are not compared. `/adf:init` writes an empty list. A project records its files with `settings.mjs set --key sharedFiles --value '["i18n/locales/*.json"]' --commit`.

`metrics.mjs candidates` names the review layers and verify checks that were quiet for three archived changes in a row. The retrospective uses it for its removal candidate. See [/adf:retro](../cycle/retro.md).
