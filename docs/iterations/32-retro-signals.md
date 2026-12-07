# Iteration 32 — Retro signals

## Goal

A retrospective reads its signals from its input and does not open the ledgers or the commits.
To do this, the iteration fixes three defects: #72, #71 and #74. A refused prose reply keeps the
agent's last lines and its turns. The signals count the apply rounds that a verify `FAIL` opened,
and the rounds that came after a fix reported done. A later fix that shares only a locale file
with a change no longer counts against that change.

## Intent

The window retrospective of a usage project on 2026-12-02 (adf 0.22.0) found three gaps in its
own figures. Its agent found the facts only when it opened the ledgers and the commits by hand.

- #72: the count of invalid replies rose. Most of them had the error "no reply file ...: a reply
  that is prose and no file is a refusal". `attempts.jsonl` keeps only the error, so the
  retrospective cannot tell an agent that hit its turn ceiling from an agent that skipped the
  write.
- #71: `lateCaught` missed the verify-`FAIL` apply rounds of #69. `prematureDone` missed the
  repeated rounds of #70: an apply round 2 on the same mismatch, and a review round 2 that found
  F1 and F2 only partly fixed.
- #74: a 51-line quick change got `fixesAfter` 5. Each of the five fixes shares only
  `i18n/locales/en.json` or `de.json` with it. Because of this, the quick cycle's fixes per kloc
  came out about twelve times the full cycle's.

These figures feed decisions. `quality.fixesPerChangeWeek` is a basis of the waiting item
`recite-before-solving`. The quick figures are a basis of `lite-path`.

## What exists (checked 2026-12-07, at 998e42b)

**The refused prose reply (#72).**

- `lib/attempts.mjs` `recordReplyAt` writes `{ name, at, event: "invalid", file, errors, mode,
  next }`. The event has no other field.
- Three callers write the error `no reply file <path>: a reply that is prose and no file is a
  refusal`: `scripts/dispatch.mjs` `recordReplyOf` (the apply roles, the review stage,
  `spec-merge`, `ingest`), `lib/verify-reply.mjs` `recordVerifyReply` (`verify c4`, `verify c8`)
  and `lib/retro.mjs` `recordRetroReply`. The script gets only `--file`. The prose went to the
  controller as the result of the Agent tool.
- The host gives the script no turn count. An agent's `.meta.json` holds `agentType`,
  `description`, `toolUseId` and `model`, and no turn field. The Agent tool's result in the parent
  transcript holds `agentId`, `description` and `status`, and no turn field. Both were checked on
  local transcripts.
- The controller sets the dispatch name as the agent's description (`schema/instructions/apply.md`).
  The metrics classify each agent by its description (`lib/metrics-facts.mjs` `classify`).
- `lib/transcripts.mjs` reads `<projectsDir>/<key>/<session>/subagents/agent-<id>.jsonl` and its
  `.meta.json` (`readSubagents`, `projectKeys`). `responses` gives one entry per API response. The
  metrics' `dispatches[].turns` is the count of these responses (`lib/metrics-facts.mjs`).
  `outliers` compares it with the level's `maxTurns`, read from `agents/<level>.md`
  (`maxTurnsFromAgents`, `lib/metrics.mjs` `maxTurnsOf`): 120, 200 and 300. Each assistant
  record keeps the runtime's `message.stop_reason`.
- A script that the controller runs has the session id in its environment
  (`CLAUDE_CODE_SESSION_ID`, `lib/runtime.mjs` `sessionId`). `test/env.mjs` removes it for the
  suite.
- **Where the log goes.** The live log `.superpowers/sdd/<change>/attempts.jsonl` is git-ignored
  (`lib/host-files.mjs` `IGNORED`). With metrics on, the archive step `metrics` copies the log into
  the archived change directory, and `commit-metrics` commits the copy (`lib/archive.mjs`
  `metricsStep`, `commitMetricsStep`). The retrospective reads that copy from the integration ref
  (`lib/retro.mjs` `input`). Thus a field on the event is committed with the archive. It does not
  stay git-ignored. The archive already commits other text from the agents' replies, in
  `review.md` and `verify.md`.

**The signals (#71).**

- `lib/retro.mjs` `lateCaught(record, events)` counts the review stage's findings and each `fail`
  or `ruled` check of `record.verify.checks`, when the last accepted review or re-review of every
  task is `clean` or `rule`. `record.verify` comes from `verify/run.json`, the last verify run
  (`lib/metrics-records.mjs` `readVerify`). The `FAIL` runs that opened apply rounds are not in it.
- `prematureDone(events)` counts each `DONE` impl or fix reply of a task that a later `fix`
  review result, or a re-review round after an impl, sent back. It reads task subjects only.
- `lib/ledger.mjs` `SCRIPTED['apply-round']`: `scripts/plan.mjs` `reopen` writes one record per fix
  task of a round. The fields are `round`, `checks` (the failing check ids of the `FAIL` record,
  comma-joined, or `none`; `lib/preflight.mjs` `failingChecks`), `task` (the `tasks.md` item, such
  as `7.1`; `lib/plan.mjs` `addRoundTask`), `group`, `base`, `verify` (the commit of the `FAIL`
  record) and `frozen`. There is no defect id, no file and no plan task number. `reopen` refuses
  unless the last verdict is `FAIL`, so every apply round answers a verify `FAIL`.
- The archived change directory holds `ledger.jsonl` (`lib/archive.mjs` `refreshLedger`) and
  `review.md`. `input` reads only the `metrics.json` and `attempts.jsonl` blobs of each change
  (`lib/window.mjs` `readBlobs`).
- The review stage's events (`ai-review r<k>`, `ai-fix F<n> r<k>`) carry no result
  (`scripts/dispatch.mjs` `replyErrors`). The findings of each round and the fix replies stay in
  `.superpowers/sdd/<change>/review/`, which archive does not copy. `review.md` keeps one row per
  finding: `| # | Round | Severity | Where | Title | Disposition |` (`lib/review-state.mjs`
  `assemble`). `checkRecord` reads the id, the severity, the location and the disposition kind
  (`fixed`, `dismissed`, `recorded`, `accepted`, `outstanding`). It does not read the round.
- A re-review result keeps `previous[]`, the status of each open finding (`addressed` or
  `not-addressed`; `lib/reply.mjs`). `prematureDone` does not read it.
- `docs/lessons/retro.md` quotes `export function lateCaught(record, events)`, `export function
  prematureDone(events)` and `function mergeFigures(root, history, entries, { asOf, excluded })` as
  evidence. `scripts/check-lessons.mjs` fails when a quoted phrase is gone.

**`fixesAfter` (#74).**

- `lib/window.mjs` `mergeFigures` (lines 321-349): for each merge, `touched` is the set of files
  outside `excluded`. `diffLines` sums their lines. A later first-parent fix commit counts when it
  touches any file of `touched`. `excluder` joins `EXCLUDED`, the registry's debt tree and
  `exclude` (the knowledge base's paths, `lib/retro-run.mjs` `windowStep`). An excluded file leaves
  both `diffLines` and the fix link.
- `fixesAfter` feeds `quality.fixesAfter` and `quality.fixesPerChangeWeek` (`METRICS`), and the
  Changes table of the report (`lib/retro-render.mjs`).
- `buildSidecar` compares the aggregates with the previous window (`delta`). A metric that it
  cannot compare goes to `notCompared` with a reason.
- `adf/settings.json` (`lib/settings.mjs`, `schema/settings.schema.json`): one key per value, a
  default for each key (`DEFAULTS`), the paths checked inside the project (`PATHS`).
  `settings.mjs set` checks and writes one key. `renderSettings` shows every key to the plan and
  verify agents. The registry (`.claude/adf-extensions.json`) holds `metrics.enabled`,
  `metrics.pricesUrl` and the globs of the review filter. `metrics.enabled` has a setter
  (`metrics.mjs switch`); `metrics.pricesUrl` has none.

## Approaches

- **#72, the source.** Picked: the script reads the dispatched agent's own transcript. It finds
  the agent by the dispatch name. Rejected: the controller passes the prose through a new
  `--prose-file` flag; the model would do a script's work, and could trim or forget the text.
  Rejected: drop the turn count; without it, the ceiling cannot be told.
- **#72, the turn count.** Picked: count the responses of the agent's last run from its transcript,
  as the metrics count turns. Rejected: the host's figure; the host gives none to the script.
  Rejected: the record's `dispatches[].turns`; it is written at archive, and it counts the agent's
  whole life, not the refused run.
- **#71, `lateCaught`.** Picked: one caught entry for each `apply-round` record of the archived
  ledger copy. Rejected: add the `FAIL` runs to the record's `verify` group at archive; this does
  not reach the changes already archived, and the record format changes.
- **#71, the same defect in apply rounds.** Picked: two rounds in a row whose `FAIL` records name
  a common check id. Rejected: a common check and an overlap of the fix tasks' Files from
  `plan.md`; the signal would depend on the plan format for a small gain. Rejected: count every
  round from 2; a second `FAIL` on another check is a new defect.
- **#71, the same defect in review rounds.** Picked: a finding of round k on the file of a finding
  fixed in round k-1, read from the archived `review.md`. Rejected: read the attempts log; its
  review-stage events carry no result. Rejected: copy the review state into the record at
  archive; this does not reach the changes already archived.
- **#74.** Picked: option 1, a project setting that lists the shared files. Rejected: option 2,
  hunk overlap; it needs a `git blame` per fix and file, it misses a fix that only adds lines next
  to the change's code, and it changes the figure for every file at once. Rejected: option 3, the
  files most changes of the window touch; the result depends on the window (in `--change` mode,
  every file of the one change is "touched by most"), the threshold is arbitrary, and it hides a
  real fix of a file that many changes touch.

## Decisions

The developer was not available. Every call below is the designer's.

- **#72, which agent.** The reader looks in the session that `CLAUDE_CODE_SESSION_ID` names, under
  the project keys of the change (`projectKeys`: the change's checkout and the main checkout). It
  takes the agents whose `.meta.json` `description` equals the dispatch name. When several match
  (a fresh retry), it takes the one with the newest record. The reader is in `lib/transcripts.mjs`,
  the one runtime-specific module.
- **#72, the fields.** On a refusal for a missing reply file, the `invalid` event gains `prose`:
  - `turns`: the responses (`responses`) after the agent's last user record that holds text and no
    tool result, that is, the dispatch prompt or the resume message. A resumed agent starts a new
    count, as the runtime's ceiling does.
  - `maxTurns`: the ceiling of the agent's level, from its agent file (`maxTurnsFromAgents`); null
    when the level is not known.
  - `atCeiling`: `turns >= maxTurns`; null when `maxTurns` is null.
  - `stopReason`: the last response's `stop_reason`, as the runtime wrote it.
  - `tail`: the last 20 lines of the text of the agent's last response that holds text, at most
    2,000 characters, cut at the start; `truncated` is true when the text was cut.
- **#72, absent is not zero.** When the reader cannot find the agent, `prose` is `{ none:
  "<reason>" }`: no session id, a runtime other than Claude Code (`transcripts of runtime codex are
  not read`), no project key, or no agent with that description. A read that throws gives `{ none:
  "<error>" }`. It never fails the record of the reply.
- **#72, scope.** Only the refusal for a missing reply file gets `prose`. An invalid reply that has
  a file keeps its errors only. One helper in `lib/attempts.mjs` gives the error and `prose` to the
  three callers, so the error text stays in one place.
- **#72, privacy.** The text stays in the change's records. The live log is git-ignored. With
  metrics on, archive commits a copy of the log in the archived change directory, so the capped
  tail is committed and pushed with the archive, and the retrospective reads it there. With
  metrics off, archive copies no log, and the tail goes away with the worktree. The retrospective
  sends the tail to its agent. A finding that quotes the tail leaves the project only after the
  developer's yes at the `file` step. The guide page on metrics says this.
- **#72, the retrospective's input.** Each change of the input gets `refusals`: the `invalid`
  events that carry `prose`, with the name, the time and the fields above. Two keys join `values`:
  `changes.<name>.refusals.prose` (the count) and `changes.<name>.refusals.atCeiling`. Neither key
  exists when the change has no attempts log. `schema/prompts/retro.md` names the refusals.
- **#71, the input.** `input` also reads `ledger.jsonl` and `review.md` from each change's archive
  directory on the ref. `checkRecord` returns the round of each findings row (the Round column;
  null in a record without it).
- **#71, `lateCaught`.** Each `apply-round` record adds one caught entry, `{ stage: "apply-round",
  round, task, checks }`, and counts 1. The unit is the fix task, as the issue asks: each task
  fixes one thing that verify caught. The gate is unchanged: every task's last accepted review or
  re-review passed (`clean` or `rule`). With no ledger blob, the detail holds `ledger: { none:
  "<reason>" }`, and the value counts the other sources.
- **#71, `prematureDone`.** The task cases are unchanged. Two kinds of case are added, each
  counted once per round:
  - an apply round k (k is 2 or more) whose `FAIL` names a check that round k-1's `FAIL` named:
    `{ how: "apply round", round: k, after: k-1, checks: [the common ids] }`. The checks of a
    round are the union over its records. A round with `checks: none` matches nothing.
  - a review round k (k is 2 or more) with a finding on the file of a round k-1 finding that is
    `fixed`: `{ how: "review round", round: k, after: k-1, pairs: [{ finding, fixed, file }] }`.
    The file is the Where cell without a trailing `:<line>`.
  A gap (no ledger, no `review.md`, a `review.md` with no Round column) is named in the detail's
  `gaps`, and the value counts what was read.
- **#71, what is not read.** A defect class that iteration 30 (#70) may add to a round's task is
  not read. The values keys of the signals do not change; only their detail grows.
- **#74, the key.** `sharedFiles` in `adf/settings.json`: a list of globs relative to the project
  root, matched as `EXCLUDED` is (`globToRegExp`), default `[]`, checked inside the project like
  the other path keys. Why the settings file and not the registry: the settings hold the project's
  own paths (`packages`, `worktreeCopies`), and `settings.mjs set` already checks and writes a key.
  The registry would need a new setter and a contract entry. `renderSettings` shows the key to the
  plan and verify agents; this is harmless.
- **#74, the rule.** A later fix counts against a change when it touches a file the change
  touched that is neither excluded nor shared. `diffLines` still counts the shared files: a locale
  key is delivered work. A change that touched only shared files gets `fixesAfter` 0.
- **#74, where it is read.** The window reads `adf/settings.json` from the ref's tree, as it reads
  the records. A file that fails its schema refuses the step and names the file, as `readSettings`
  does.
- **#74, what the sidecar shows.** The sidecar holds `sharedFiles`, the globs in force. Each
  change's `git` gains `sharedOnly` (the fix commits that shared only a shared file with the
  change, not counted) and `fixLinks` (for each counted fix, the change's files it touched). With
  `fixLinks`, a reader can see a link that only a shared file makes, and propose the key.
- **#74, the delta.** When `sharedFiles` differs from the previous sidecar's (absent is `[]`),
  `quality.fixesAfter` and `quality.fixesPerChangeWeek` go to `notCompared` with the reason "the
  shared files changed". Otherwise the first window after the key is set would report a gain that
  is only a change of rule.
- **#74, setup.** `/adf:init` writes `[]` (`INITIAL`) and asks nothing. `/adf:update` needs no
  migration: an absent key reads as `[]`. The developer records the files with `settings.mjs set
  --key sharedFiles --value '["i18n/locales/*.json"]' --commit`.
- **Formats.** No version changes. The `invalid` event gains an optional field, and older lines
  read as before. `metrics.json` and `contract/metrics-format.md` do not change. The sidecar and
  the retrospective's input gain fields; `SIDECAR_VERSION` and `INPUT_VERSION` stay 1.
- **Version.** Only the core `adf` changes. Its version equals the package version and stays
  0.22.0 until the release. The entries go under `## [Unreleased]` in `CHANGELOG.md`.

## Non-goals

- A filter for secrets in the tail. No rule finds them reliably. The cap and the developer's yes
  before an upstream filing stay the guard.
- `prose` for an invalid reply that has a file, and for the replies that write no attempts event
  (`land`, `scope`, `quick`).
- Codex session files. The core reads Claude Code transcripts only.
- The review loops of a group, of the final review and of the sweep in `prematureDone`. A
  re-review's `not-addressed` status could tell the same defect there. A follow-up issue can take
  it.
- A defect class on a round's task (#70, iteration 30).
- `/adf:init` proposing shared files.
- Hunk overlap or `git blame` for the fix link; a change of `diffLines` or of the per-kloc figures.
- Re-measuring the records already archived. Every new rule reads what the archive already holds,
  so it applies to past changes too, except the `prose` field, which only new refusals carry.

## Steps

1. **#72.** In `lib/transcripts.mjs`, the reader of the refused agent's last run. In
   `lib/attempts.mjs`, the `prose` field and the helper for the three callers (`recordReplyOf`,
   `recordVerifyReply`, `recordRetroReply`); the comment at the top names the new field. In
   `lib/retro.mjs` `input`, the `refusals` of each change and the two keys; `schema/prompts/retro.md`
   names them. Guide: `docs/guide/concepts/metrics.md`, what is collected and where it is kept.
   Specs: `transcripts.spec.mjs` (the agent found by name, the newer of two, the turns of the last
   run after a resume, the cap, Codex, no session id); `dispatch.spec.mjs` (a missing reply file
   records `prose`, a reply with a file does not); `verify.spec.mjs` and `retro.spec.mjs` (the same
   for their callers; the input's refusals). `npm test` green.
2. **#71.** `checkRecord` returns the round of each row. `input` reads `ledger.jsonl` and
   `review.md`. `lateCaught` and `prematureDone` as decided. The header of `lib/retro.mjs` and the
   `premature-done` class of `schema/prompts/retro.md` say what they count. The row of
   `docs/lessons/retro.md` that quotes `lateCaught` and `prematureDone` (line 47) follows the new
   signatures and names the new sources. Guide:
   `docs/guide/concepts/metrics.md`, "The retrospective's numbers". Specs: `retro.spec.mjs` keeps
   `signals: a task review left open counts nothing late` and adds: two apply rounds after clean
   task reviews give two entries; a task review left at `fix` gives 0; round 2 sharing `c4` with
   round 1 gives one case, round 2 on another check none; a review round 2 finding on F1's file
   gives one case, on another file none; a `review.md` with no Round column gives none and names
   the gap; no ledger blob names the gap. `review-state.spec.mjs`: the round of each row.
   `npm test` green.
3. **#74.** `sharedFiles` in `schema/settings.schema.json` and `lib/settings.mjs`. In
   `lib/window.mjs`: the key read from the ref's tree, the link rule in `mergeFigures`, `sharedOnly`,
   `fixLinks`, the sidecar's `sharedFiles`, and the delta rule. When the signature of
   `mergeFigures` changes, the row of `docs/lessons/retro.md` that quotes it (line 35) follows.
   Guide: `docs/guide/concepts/host-files.md` (a row in
   the settings table) and `docs/guide/concepts/metrics.md` (the fix rule). Specs:
   `settings.spec.mjs` (default `[]`, a path outside the project refused); `window.spec.mjs` (five
   fixes that share only `i18n/locales/en.json`: 5 without the key, 0 with it, all five in
   `sharedOnly`, `diffLines` unchanged; a fix that also touches a source file of the change counts;
   the key read from the ref, not the working tree; `notCompared` for the two fix metrics when the
   globs differ from the previous sidecar's). `npm test` green.
4. The `CHANGELOG.md` entries under `## [Unreleased]`: `Added` for `sharedFiles`, `Fixed` for the
   three defects. The `## Result` section of this record. `npm test` green.

## Result

Built on the branch `fix/32-retro-signals`. Nothing is released.

### What each defect became

- **#72, a refused prose reply.** The refusal for a missing reply file keeps `prose`: the turns of
  the agent's last run, its turn ceiling, `atCeiling`, the stop reason and the tail of its text,
  read from the agent's own transcript. The retrospective's input lists the refusals of each
  change and counts them in `refusals.prose` and `refusals.atCeiling`. A refusal logged before the
  field counts too, as `none: "not recorded: the refusal predates the prose field"`, and never at
  the ceiling. The copy of the log that archive commits names no machine path. Commits `8855d1b`,
  `1f67686`, `ffe8fa3`.
- **#71, the signals.** `lateCaught` adds one entry for each fix task of an apply round.
  `prematureDone` adds an apply round whose `FAIL` repeats a check of the round before, and a
  review round that finds the file of a fixed finding again. Both read the archived `ledger.jsonl`;
  `prematureDone` also reads `review.md`. Commit `feb2a93`.
- **#74, a shared file.** The settings key `sharedFiles` keeps a shared file out of the fix link
  of `fixesAfter`; the diff size still counts it. The sidecar lists `sharedOnly` and `fixLinks`.
  The settings refuse a glob with a leading `./` or a trailing `/`, which matches no file. Commits
  `71b72b2`, `5f4bca2`.
- **From the final review, the wave-1 fan-out.** `compliance` counts each run on its own: the
  first apply, then each apply round with the row it added and the groups it froze. A change with
  an apply round no longer shows a missed fan-out. `liveWave1` is the one rule of "wave 1 and not
  frozen", for the schedule, the dispatch and the metrics. This closes two deferrals of
  iteration 29. Commit `9bf5fe0`.

### What a project sets after the next release

Record the files that many changes edit, such as locale files:
`settings.mjs set --key sharedFiles --value '["i18n/locales/*.json"]' --commit`. Without the key,
nothing changes.

### Checks run

`npm test` runs the unit tests, `check-lessons`, `check-release` and `check-guide`. All pass, with
the 5 expected skips, after each step and after the final fix wave. The diff against `main` holds no
host path and no usage project name.

### Decided during the build

The plan's rulings that changed the design's text:

- Ruling 1: a run starts after the agent's last user record with text and no tool result that is
  neither a meta record nor a compaction summary. A loaded skill does not restart the count.
- Ruling 4: `lib/dispatch.mjs` `agentTexts` gives the agent files to `maxTurnsFromAgents`, since
  `lib/attempts.mjs` cannot import `lib/metrics.mjs` without a cycle.
- Ruling 6: the signals of a change with no attempts log stay `{ value: null, reason }`.
- Ruling 13: the retro input carries `sharedFiles` and each change's `fixLinks` and `sharedOnly`,
  with no new `values` key, so the agent can propose the key.

Rulings of the final review:

- R1: archive writes the copy of `attempts.jsonl` through one scrubber, `lib/transcripts.mjs`
  `scrubber`, which the metrics share. The change worktree and the main checkout become `.`, the
  home directory `~`, and a transcript directory outside the home `<projects>`, the longest path
  first. Every string of every event is scrubbed, so `file`, `errors`, `prose.none` and
  `prose.tail` hold no machine path. The live log keeps the paths.
- `compliance` gives no value when `ledger.jsonl` does not parse: the runs are not known.
- A correction of the design: the review stage (`review.mjs response` and `fix`), `spec-merge`
  (`specs.mjs resolution`) and `ingest` (`archive.mjs ingest`) do not write the missing-reply
  error. On a missing file they throw and record no refusal. The three callers in this record are
  all the sources of the #72 error, so the fix covers each one.

Deferred:

- `retro-run` `replyStep` has no test seam for the transcript reader. `missingReply` calls
  `detectRuntime` without `scriptPath`, and runs `gitCommonDir` before the cheap checks (cost
  only).
- `applyTasks` in `lib/retro.mjs` repeats the `list` decoding of `lib/ledger.mjs`. No test covers
  an empty Where cell or a `review.md` that only says it has no findings.
- The reorder test of `sharedFiles` has no repeated glob.
