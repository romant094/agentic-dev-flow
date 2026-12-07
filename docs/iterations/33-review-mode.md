# Iteration 33 — Review mode

## Goal

A project chooses at `/adf:init` how apply reviews the code: a review of each task and of each
group merge, then the final review, as today; or one final review of the whole change with one
fix loop. The choice is a key in `adf/settings.json`. Scripts read it and enforce it; no agent
interprets it. The iteration also closes #31, review dispatches scaled to the change.

## Intent

Today apply runs three review layers: (1) a review of each task, with its fix loop; (2) a merge
review of each group; (3) the final whole-branch review and the reuse sweep, once per apply
round. On a small change most of these dispatches find nothing. In a headless benchmark (#31,
`allow-single-address-scan`, 2 tasks, 7 lines of fix) the code was done in 3 minutes, and the
next 10 minutes ran 7 review dispatches, all on the top model, with no finding. A user of the flow
asked for one code review over the whole diff instead (team meeting, 2026-11-17).

Neither way is better in general. A review per task finds a defect while its context is fresh
and fixes it at once. One review at the end costs less, and its findings surface later. So the
choice belongs to the developer, per project.

## What exists (checked 2026-12-07, at 998e42b)

The settings and init:

- **The settings file.** `schema/settings.schema.json` has `additionalProperties: false`;
  `lib/settings.mjs` `DEFAULTS` (every key, `null` or `[]`), `INITIAL` (what init writes: the
  defaults with `testFirstShares: []`), `readSettings` (an unknown key throws), `setSetting` and
  `renderSettings` (the plan and verify agents read each key). `lib/host-files.mjs` writes
  `INITIAL` at init; `lib/flow-migrate.mjs` `convertGuide` writes `{ ...DEFAULTS }` at the move
  to `adf/`. A change worktree reads its own copy of `adf/settings.json`, the one on its branch.
- **The init questions.** `skills/init/SKILL.md` steps 7 and 8 read a key with `settings.mjs
  get` and ask only when its value is null; step 10 asks the metrics switch, which lives in the
  registry with a `recorded` flag (`lib/registry.mjs` `metricsSwitch`); step 11 is the report.
- **The quick cycle.** `skills/quick/SKILL.md` has no apply: one implementer, the affected
  tests, and one round of the review stage (`ai-review r1`). `lib/preflight.mjs` `changePhase`
  refuses apply, verify and review for a quick change.

Where the reviews are wired:

- **The instruction.** `schema/instructions/apply.md`, five parts. `dispatch`: the role flags,
  the fix loop (`dispatch.mjs round`), the rulings over the Superpowers defaults, test-first, and
  "Tick a task when its last dispatch returns" (a clean review loop). `groups`: "Merge a group as
  soon as every task of it is complete" (the merge is done only when a scoped `merge-review`
  leaves the group's loop clean), the resolver `fix --group`, `group-finish`. `finish`: the final
  review's two commands, the sweep, the apply round. "The per-task code review and the final
  whole-branch review come with `subagent-driven-development`; do not invoke them by hand." Part
  sizes: start 8190, dispatch 16135, groups 5413, finish 13414, records 2683 bytes;
  `__tests__/changes.spec.mjs` holds each part under 16384 bytes, so the dispatch part has 249
  bytes left. `lib/changes.mjs` `instructionParts` and `applyInstructions` deliver the parts and
  list them with `when`.
- **The dispatch roles.** `lib/dispatch.mjs`: `TASK_ROLES` (`impl`, `review`, `re-review`,
  `fix`), `TASKLESS` (`final-review` and `merge-review` at architecture, `fix` and `re-review` at
  integration with an optional group, `sweep`), `dispatchName` and `parseName` (`T<n> review`,
  `T<n> fix r<k>`, `merge-review <G>`, `fix <G>` for the resolver, `fix <G> r<k>`, `re-review
  <G> r<k>`, `final-review`, `fix r<k>`, `re-review r<k>`, `sweep p1|p2`, `sweep r<k>`),
  `planDispatch` (places a dispatch; pure, the caller passes every read in), `ruleSkeletons`
  (`test-first` or `test-first-proof` for a `review` only), `roundOf` (`MAX_ROUNDS` 5; a task at
  the breaker goes to `adjudicate`, a group or the final review to `escalate-to-developer`).
- **The dispatch CLI.** `scripts/dispatch.mjs` `run`: `attempt`, `reply` and `round` take any
  name in the fixed form; `plan` and `prompt` go through `planDispatch`. `promptFor` runs the
  test-first proof inside the `review` prompt of a test-first task (`lib/tdd-proof.mjs`
  `taskProof`), gives the final review its range (`lib/sweep.mjs` `changeRange`: the apply
  round's base, else the merge base of the change's base, to HEAD) and the deferred minor
  findings (`lib/loop.mjs` `writeDeferred`). `withRecords` adds the proof's critical finding to a
  task review's result (`lib/loop.mjs` `withProofFinding`). `lib/guard.mjs` `targetsOf` places
  each dispatch of a round through `planDispatch`.
- **The impl result.** `lib/reply.mjs` `impl.compute`: `next` is `review` after an `impl`,
  `re-review` after a `fix`, or `read-concerns`, `provide-context`, `blocked` by status.
- **The tick gate.** `lib/tasks.mjs` `tickGate` needs the task's review loop clean
  (`lib/loop.mjs` `subjectState`, `notClean`): an accepted review is required. `evidenceGate`
  takes a bench pass on its evidence file instead.
- **The test-first proof.** `lib/tdd-proof.mjs` `taskProof`: with `testFirstShares` a list, it
  runs on the commit and the test command of the task's accepted `T<n> impl` result, in a
  throwaway worktree, with the shared paths linked from the task's group worktree (found through
  `planDispatch`), and keeps `tdd/T<n>.json`. With `testFirstShares` null, the reviewer runs
  `tdd-proof.mjs` itself (skeleton `test-first`). Once `group-finish` removed the group worktree,
  `taskProof` has no source for the shared paths.
- **The group merge.** `lib/groups.mjs` `mergeGroup` returns `empty: true` for a group with no
  commit, which needs no merge review. `finishGroup` removes the worktree and pushes; nothing in
  it checks the merge review. The merge review is gated by the instruction only.
- **Apply complete.** `lib/apply-status.mjs` `applyStatus`: `complete` is every item ticked,
  every group merged with no worktree kept, no open sweep finding and no `sweep.error`. The final
  review's loop is not read: it too is gated by the instruction only.
- **The ledger.** `lib/ledger.mjs` `SCRIPTED` and `appendScripted` (records a script writes:
  `consolidation`, `re-sweep`, `switch`, `apply-round`), `applyRound`. `lib/preflight.mjs`
  `record` writes the session record, best effort: a runtime with no session id runs the phase.
- **The metrics and retro readers.** `lib/retro.mjs` `lateCaught` needs every task's last
  accepted review or re-review passed; with no task review it is null ("no accepted task review
  with a result"). `prematureDone` reads a DONE impl that a task review sent back.
  `lib/window.mjs` `roundsPerTask` averages each task's highest round, so a change with no task
  loop reads 0. `lib/metrics-records.mjs` `readCompliance` counts a wave-1 group as fanned out
  only from a group dispatch name (`merge-review <G>`, `fix <G>`, `re-review <G>`), so a change
  with no merge review reads as not fanned out. `removalCandidates` skips a record that lacks a
  layer. The record has an optional top-level `cycle` (`lib/metrics.mjs`,
  `schema/metrics.schema.json`, `contract/metrics-format.md`). `lib/attempts.mjs` `ROUND_ROLES`
  count the final review, the sweep and their loops from the apply round's start.
- **The lessons.** `docs/lessons/apply.md` rows on the merge review (line 74), the test-first
  review (104), the per-task and final reviews from the skill (105), the final review's level
  (106).

Issue #31 lists four options: (1) skip the merge review of a group of one task when its task
review passed with no open finding; (2) below a size threshold, skip the merge reviews and run
the sweep as one pass; (3) a review profile set at propose from the plan size; (4), the
developer's comment of 2026-11-17, a review mode set at `/adf:init`, `per-task` or `final-only`,
with "the size-based scaling of options 1–3 within `per-task`".

## Approaches

- **Where the setting lives.** Picked: a key of `adf/settings.json`, as the roadmap and the
  developer's request say. Rejected: the registry, as `metrics.enabled`; the settings hold the
  values apply's scripts read.
- **When it is read.** Picked: once per change, at its first apply preflight, written to the
  ledger; every later script reads the record. Rejected: read the settings at each call; a
  settings commit in the middle of a change would leave tasks reviewed under two modes.
  Rejected: write it in the change's metadata at propose; the mode in force when apply starts is
  the one that counts, and propose needs no change.
- **How it is enforced.** Picked: the scripts refuse the dispatches the mode skips and gate on
  the reviews the mode keeps. Rejected: an instruction paragraph per mode alone; the agent would
  interpret the mode.
- **The instruction text.** Picked: a sixth part, `final-only`, listed only in that mode.
  Rejected: edits inside the `dispatch` part; it has 249 bytes left, and a `per-task` run would
  read rules that do not apply to it.
- **#31.** Picked: fold it in. Option 4 is this iteration; option 1 lands in `per-task` mode.
  Rejected: options 2 and 3 now; they need a size threshold that no data calibrates yet.

## Decisions

The developer's (2026-12-07, confirmed in these words):

- A project-wide setting, chosen at `/adf:init`: review per round as today, or one review at the
  end.
- In the end mode, the task reviews and the merge reviews do not run. One final review of the
  whole change runs, and one fix loop fixes its findings.
- The setting lives in JSON and is read by script, never interpreted by the agent.

From the developer's comment on #31 (2026-11-17): the choice belongs to the developer; the
review stage stays in both modes.

The designer's calls:

- **The key and its values.** `reviewMode` in `adf/settings.json`: `"per-task"` (today: task
  reviews, merge reviews, the final review) or `"final-only"` (the final review alone). The
  names are the developer's own, from #31. `null` means not chosen and reads as `per-task`.
  The schema takes the two strings or null.
- **The default.** `DEFAULTS` and `INITIAL` hold `reviewMode: null`, so a new project, a
  migrated project and a project that never answers keep today's behaviour. `/adf:update` needs
  no migration: an absent key reads as null.
- **`/adf:init` asks.** A new step after the affected tests command: `settings.mjs get --key
  reviewMode`; when the value is null, explain the two modes in one sentence each (from the #31
  comment) and offer `per-task` first; record the answer with `settings.mjs set --key
  reviewMode`. The report gets one line `Review mode: <mode>`. Running `/adf:init` again in a
  project set up earlier asks once.
- **`/adf:quick` ignores the key.** It has no apply; its one review round is the review stage's.
  Verify and the review stage run the same in both modes.
- **The record.** The first `preflight.mjs --phase apply` of a change that passes writes a
  scripted ledger record `review-mode` with `mode` and `source`: `settings` (the change
  worktree's `adf/settings.json` sets it), `default` (null), or `in-flight` (the change has apply
  events in `attempts.jsonl` and no record: its apply started before the release, so it is
  `per-task`). Later preflights write nothing. An apply round after a verify `FAIL` keeps the
  mode. A settings commit later never moves it. A failed write refuses the preflight, since every
  later script reads the record. A read with no record gives `per-task`. `preflight` returns
  `reviewMode`, and `apply-status.mjs` reports it.
- **The dispatch refusals.** In `final-only` mode, `planDispatch` refuses `T<n> review`, `T<n>
  re-review r<k>`, `T<n> fix r<k>`, `merge-review <G>`, `fix <G> r<k>` and `re-review <G> r<k>`,
  naming the mode. `dispatch.mjs attempt`, `reply` and `round` (`--task`, `--group`) refuse the
  same names, and so does the tree guard's snapshot, which places dispatches through
  `planDispatch`. One pure function holds the table (`lib/dispatch.mjs`). Allowed: `T<n> impl`,
  the resolver `fix <G>` (no round), `final-review`, `fix r<k>`, `re-review r<k>`, the sweep and
  its consolidation, `investigate`.
- **The next step of an impl.** In `final-only` mode `lib/reply.mjs` computes `next: tick` where
  `per-task` says `review`. `read-concerns`, `provide-context` and `blocked` stay.
- **The tick gate.** In `final-only` mode `tickGate` needs the task's last accepted `T<n> impl`
  result with status `DONE` or `DONE_WITH_CONCERNS` and `tests.result` `pass`. A later
  `NEEDS_CONTEXT` or `BLOCKED` result is the last one and refuses. `--evidence` is unchanged.
- **The test-first proof.** In `final-only` mode, with `testFirstShares` a list, the tick of a
  test-first task runs `taskProof` first, while the group worktree still exists, and returns its
  result as `proof`. A false proof never refuses the tick: there is no task loop to fix it in.
  The final review's prompt carries each proof's lines, and `dispatch.mjs reply` adds one
  `critical` finding of category `tests` to the final review's result for each task whose proof
  is false while its commit passes (`withProofFinding`, for several tasks). With
  `testFirstShares` null, the final review's prompt lists each test-first task with its commit
  and test command, and a skeleton `final-test-first` has the reviewer run `tdd-proof.mjs` on
  each, with the change worktree as the source of the shared paths.
- **The merge review.** `group-merge` returns `mergeReview`, `required` or `skip`, and its
  `reason`. In `final-only` mode it is `skip`. In `per-task` mode it is `skip` for an empty merge
  and, #31 option 1, for a group of one task whose task loop is clean and for which no resolver
  `fix <G>` is recorded; else `required`. `group-finish` computes the same and refuses
  `required` while the group's loop is not clean. This is a new script gate in `per-task` mode;
  the instruction already requires that review.
- **The final review.** Its range is unchanged: `changeRange`, the whole change in round 0, the
  round's range in an apply round. Its level stays architecture. In `final-only` mode its prompt
  adds `Review mode`, `Tasks` (each task of the plan, or of the apply round, with its Files),
  `Implementer concerns` (the `concerns` of each task's last accepted impl result) and the proof
  field; a skeleton `final-only` says that no task or merge review ran, and that the review
  checks each task against its **Behaviour and acceptance** and its Files, and each merge for its
  meaning (`merge-meaning`). The orchestrator still writes the question file.
- **The fix loop after the final review.** Unchanged in both modes: `dispatch.mjs round` with
  neither `--task` nor `--group`, `fix r<k>` then `re-review r<k>`, at most 5 rounds, the fix at
  integration and one level up from round 2, `escalate-to-developer` at the breaker. The
  re-review's `unplanned` files get "Added during apply" lines as today.
- **The sweep.** Unchanged in both modes: two passes after the final review's fixes, the
  consolidation rounds, and an open finding keeps apply from complete. It is the duplicate check,
  not a code review, and the developer's request names only the task and merge reviews.
- **Apply complete.** `apply-status.mjs` adds `final: { state, open }`, the final review's loop
  (`subjectState(..., 'final')`, from the apply round's start), and `complete` needs it clean, in
  both modes. The report names the review mode in one line.
- **The instruction.** `apply.md` gets a sixth part, `final-only`, read before the first
  dispatch. It replaces, for that mode, the dispatch part's review loop and tick rule, the
  Superpowers ruling that brings the per-task reviews, and the groups part's merge review.
  `applyInstructions` lists it only when the change's record says `final-only`. The dispatch part
  gets no new text. The `groups` part routes on `group-merge`'s `mergeReview`.
- **The metrics and the retro.** The metrics record gets an optional top-level `reviewMode`,
  from the ledger record, as `cycle` is optional (no schema version change). In `final-only`
  mode: `lateCaught` takes the final review loop's last accepted result as the gate in place of
  the task reviews; `prematureDone` is null with its reason; the window's
  `efficiency.roundsPerTask` is null for the change, never 0. `readCompliance` counts a wave-1
  group as fanned out also from its merge commit on the change branch, in both modes. The retro
  input names each change's mode; the aggregates are not split by mode.
- **#31 folds into this iteration.** Option 4 is the review mode. Option 1 lands in `per-task`
  mode (above). Options 2 and 3 are not taken: they need a size threshold, and no data
  calibrates one; the retro's waiting item `lite-path` asks that question. The benchmark case
  costs 3 review dispatches in `final-only` mode (the final review and two sweep passes) in place
  of 7. The last commit closes #31, and its comment names `lite-path` for size scaling.
- **Version.** Only the core `adf` changes. It stays 0.22.0 until the release. The entries go
  under `## [Unreleased]` in `CHANGELOG.md`, with the note to run `/adf:init` once to choose the
  mode.

## Non-goals

- A mode per change, or a switch for a change in flight.
- Size-based scaling (#31 options 2 and 3).
- A sliced final review for a large diff.
- A sweep of one pass, or a sweep folded into the final review.
- Changes to verify, the review stage or the quick cycle.
- Aggregates split by mode in the window.
- A refusal of `ledger.mjs ruling --subject T<n>` in `final-only` mode.

## Depends on

- Iterations 29 to 32 land first: 29 changes `planDispatch` and the guard (#77, #67), and 32
  changes `lateCaught` and `prematureDone` (#71). Step 1 reads the places named above again at
  the HEAD the iteration starts from.
- Iteration 26 removes the handoff paragraph of the `records` part.

## Steps

1. **The key.** `settings.schema.json` `reviewMode`; `DEFAULTS` and `INITIAL` null. Specs:
   `settings.spec.mjs`, `extensions.spec.mjs` (the initial file), `flow-migrate.spec.mjs` (the
   converted settings hold null). Guide: the settings table of
   `docs/guide/concepts/host-files.md`. `npm test` green.
2. **The record.** `lib/review-mode.mjs` (the modes, the record, the read), the scripted ledger
   kind `review-mode`, the apply preflight's write and its `reviewMode` output, `apply-status`'s
   `reviewMode`. Specs: `preflight.spec.mjs` (from the settings, from a null value, a change in
   flight, a later settings change that does not move it, an apply round that keeps it, a failed
   write that refuses), `ledger.spec.mjs`, `apply-status.spec.mjs`. Guide:
   `docs/guide/cycle/apply.md` (the mode is read once, at the start) and its `sources:`.
   `npm test` green.
3. **The refusals.** The refusal table in `lib/dispatch.mjs`, used by `planDispatch`;
   `dispatch.mjs attempt`, `reply` and `round`, and `lib/guard.mjs` `targetsOf`; `lib/reply.mjs`
   `next: tick`. `apply.md` gets the `final-only` part with the dispatch rules; `lib/changes.mjs`
   lists it per mode.
   Specs: `dispatch.spec.mjs`, `reply.spec.mjs`, `changes.spec.mjs` (the parts per mode, each
   under 16 KB), `apply-git.spec.mjs` (a snapshot naming a refused dispatch refuses). The
   lessons row of line 105. Guide: `docs/guide/cycle/apply.md`, "What it does", per mode.
   `npm test` green.
4. **The tick and the proof.** `tickGate` per mode; the proof at the tick of a test-first task;
   the `tasks.mjs` header. Specs: `tasks.spec.mjs` (a done impl ticks, a blocked one refuses, a
   false proof is returned and does not refuse). The `final-only` part; the lessons row of line
   104. Guide: `docs/guide/cycle/apply.md`, the tick. `npm test` green.
5. **The merge review.** `group-merge`'s `mergeReview`; the `group-finish` gate; #31 option 1.
   Specs: `apply-git.spec.mjs`, `group-finish.spec.mjs` (required and not clean refuses; an
   empty merge, a one-task group with a clean loop and no resolver, and `final-only` skip). The
   `groups` and `final-only` parts; the lessons row of line 74. Guide:
   `docs/guide/cycle/apply.md`, the merge. `npm test` green.
6. **The final review and complete.** The prompt fields, the skeletons `final-only` and
   `final-test-first`, `ruleSkeletons`, the proof findings in the final review's reply;
   `apply-status`'s `final` and `complete`, the report line. Specs: `dispatch.spec.mjs`,
   `apply-status.spec.mjs`. The `finish` and `final-only` parts; `skills/apply/SKILL.md` step 5;
   the lessons row of line 106. Guide: `docs/guide/cycle/apply.md`, the final review.
   `npm test` green.
7. **Init.** The new step of `skills/init/SKILL.md`, the steps after it renumbered with their
   cross-references, the report line. Guide: `docs/guide/getting-started/claude-code.md`, the
   values `/adf:init` asks. `npm test` green.
8. **The metrics and the retro.** `reviewMode` in the record (`lib/metrics.mjs`,
   `schema/metrics.schema.json`, `contract/metrics-format.md`); `lateCaught`, `prematureDone`,
   `roundsPerTask`, `readCompliance`; the mode in the retro input. Specs: `metrics.spec.mjs`,
   `metrics-records.spec.mjs`, `retro.spec.mjs`, `window.spec.mjs`. Guide:
   `docs/guide/concepts/metrics.md`, `docs/guide/cycle/retro.md`. `npm test` green.
9. `docs/roadmap.md` row 33 names #31; `CHANGELOG.md` entries under `## [Unreleased]`; the
   `## Result` section of this record. `npm test` green.

Every step ends with `npm test` green.

## Controller's additions (2026-12-08)

The developer is away; these are the controller's calls, made after iterations 29 to 32 landed.

- **The names.** `reviewMode` takes `per-task` or `final-only`, the developer's own names from the #31
  comment. The developer's words of 2026-12-07 ("review after each round" / "one review at the end")
  describe the same two modes.
- **Acceptance in `final-only` (#69, iteration 30).** The task review answers each acceptance item with
  its covering test. In `final-only` no task review runs, so the final review carries every task's
  acceptance items (numbered per task) and answers them in the same `acceptance` shape, checked by the
  same script rules; an uncovered item becomes a `tests` finding of the final review with the same
  severity rule (important in a test-first task, minor otherwise).
- **Defect classes in `final-only` (#70, iteration 30).** The fix of the final review states the defect
  class of each finding and every instance, as an apply fix does today; the final re-review checks the
  missed places. No new rule: the existing `fix`/`re-review` checks apply to the final loop.
- **Read again at the starting HEAD.** Iterations 29 to 32 changed `planDispatch` (frozen groups,
  `singleGroup`/`liveWave1`), the guard targets and round paths, `replyContext`/`acceptanceContext`,
  `classFacts`, `lateCaught`/`prematureDone` (apply rounds and review rounds), `readCompliance` (live
  wave-1 groups per round) and the settings (`levelModels`, `sharedFiles`). The plan re-reads each and
  settles drift in a ruling.
- **A small carried fix (iteration 32's parked item).** The archive scrub of `attempts.jsonl` replaces
  the projects directory, but the dash-encoded project key under it (which holds the user name) can still
  reach `prose.none` of a thrown transcript read. Add the encoded key (`encodeKeys` in
  `lib/transcripts.mjs`) as one more scrub pair, with a test. It is its own small step, first.
