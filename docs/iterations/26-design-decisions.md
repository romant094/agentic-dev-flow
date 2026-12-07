# Iteration 26 — Design decisions: the handoff threshold

## Goal

Remove the apply handoff threshold, which is not load-bearing (#45). Keep the `handoff` record
that a blocked group writes.

## Intent

The roadmap row 26 held two design decisions: the handoff threshold (#45) and review dispatches
scaled to the change (#31). #31 moves to iteration 33, the review mode, because the developer's
review mode is option 4 of #31 (the comment of 2026-11-17). This iteration takes what is left:
#45.

The threshold tells the orchestrator to finish the current group, record a `handoff` and stop for
a fresh session at a group boundary after several merges, at a harness compaction, or after a
dispatch with an anomalous turn count. Two window retrospectives of a usage project read it:

- `2026-11-19-window` (adf 0.21.0, 50 changes) decided `remove`. No change took a handoff
  (`autonomy.sessions.median` 1, `autonomy.clears.mean` 0). A compaction fired in three changes
  (`context.compactions.mean` 0.5), none handed off, and none shows an incident traced to the
  compaction.
- `2026-12-02-window` (adf 0.21.0 and 0.22.0, 35 changes) named it the removal candidate again.
  No handoff record (sessions per change 1.09, clears 0). The compaction trigger fired (0.55 per
  change), and each change ran on in one session. It kept the decision at `wait` for one reason:
  the three changes that compacted are also the largest and the ones with late catches (#69,
  #70), so the window cannot separate compaction from size. Its exit condition: remove the rule
  when a window shows a large change that compacts with no late catch, or when no window applies
  it.

The rule was never applied in 85 changes. A window cannot show what an unapplied rule prevents:
the runs with the rule are the runs without it. The second exit condition of the `wait`, "no
window applies it", now holds for two windows in a row. The orchestrator reads the paragraph at
every group boundary, so the removal also shortens a part it reads often.

## What exists (checked 2026-12-07, at 998e42b)

- **The rule.** `plugins/adf/schema/instructions/apply.md`, part `records`, the paragraph
  "**Handoff instead of mid-apply compaction.**" (lines 693-701). The part's marker (line 670)
  says when it is read: "with start, before anything is dispatched, and again at every group
  boundary: the execution ledger, the handoff, a failed skill invocation". The ledger bullet
  (lines 685-687) says "a `handoff` at a handoff, written by `apply-status.mjs handoff`".
- **No value sets it.** The threshold is prose only. `schema/settings.schema.json` and
  `lib/settings.mjs` `DEFAULTS` hold no key for it, the registry holds none
  (`lib/registry.mjs`), and the old planning guide had no section for it
  (`lib/flow-migrate.mjs` `convertGuide`). So `/adf:update` has nothing to migrate. For the
  record: the settings schema has `additionalProperties: false`, and `readSettings` throws on an
  unknown key; a key removal would need a migration, but there is no key.
- **What stays.** `apply-status.mjs handoff` (`lib/apply-status.mjs` `recordHandoff`) writes the
  `handoff` ledger record of a blocked group at the round-5 breaker (apply.md, part `groups`,
  "Wave 2, and a blocked group"). `applyStatus` reads the last `handoff` for `blocked` and
  `lastHandoff`. The metrics record counts `ledger.handoffs` (`schema/metrics.schema.json`). The
  `dispatch.mjs round` count "survives a handoff" (apply.md line 212). The context figures
  (`context.peak`, `context.compactions`, `autonomy.*`) stay window metrics
  (`lib/window.mjs` `METRICS`), and archive's `hurtSignals` (`lib/archive.mjs`) still names a
  compaction.
- **The waiting item.** `schema/retro-waiting.json`, item `handoff-threshold`, first of four.
  `lib/window.mjs` `readWaiting` reads the file, and `buildSidecar` copies the items into the
  sidecar; `lib/retro.mjs` `input` reads them from the sidecar (`sidecar.waiting`), and `check`
  wants each item answered once. So a retrospective whose sidecar was built before the removal
  still answers `handoff-threshold`, and a new one does not.
- **The retro prompt.** `schema/prompts/retro.md` line 44: "The handoff threshold is the first
  rule to name when it is not load-bearing."
- **The tests that name it.** `__tests__/window.spec.mjs` "the waiting items: known metric keys,
  the handoff threshold first, values from the aggregates" (first id, four items);
  `__tests__/retro.spec.mjs` (lines 204, 285, 313: the ids and two refusal messages).
  `__tests__/changes.spec.mjs` checks the part names and that each part is under 16 KB; the
  `records` part is 2683 bytes.
- **The lessons.** `docs/lessons/apply.md` rows "Handoff instead of mid-apply compaction"
  (line 112, evidence `apply.md`: `Handoff instead of mid-apply compaction.`) and "The handoff
  threshold is observable proxies" (line 113, evidence the apply.md phrase `never a
  self-estimate of the context size`, the `"id": "handoff-threshold"` of the waiting file and
  the window test title). `docs/lessons/retro.md` row "The handoff threshold is the first
  removal candidate to name" (line 39, evidence the retro prompt's sentence). Prose mentions:
  `docs/lessons/metrics.md` line 19, `docs/lessons/retro.md` line 22.
  `scripts/check-lessons.mjs` fails when a cited phrase is gone.
- **The guide.** `docs/guide/cycle/apply.md`, "How it resumes": "At a group boundary, the
  command can record a handoff and stop for a fresh session." No other guide page names the
  threshold or the waiting item.

## Approaches

- **Picked: remove the rule, the waiting item and the retro prompt's sentence; keep the blocked
  group's `handoff` record.** The rule is not followed, and its absence cost nothing observable.
- Rejected: keep it at `wait` until a window separates compaction from size (the 2026-12-02
  decision). No window can show what an unapplied rule prevents.
- Rejected: replace the prose with a script trigger, for example `apply-status.mjs` says
  `handoff: true` after a compaction. No data shows a cost that a handoff would bound.
- Rejected: drop only the waiting item and keep the paragraph. A rule nobody follows stays in a
  part the orchestrator reads at every group boundary.

## Decisions

The roadmap says the developer decides this first. The developer is away, so these are the
designer's calls, for the developer's review:

- **Remove now.** Basis: the 2026-11-19 decision `remove`, and the second exit condition of the
  2026-12-02 `wait` ("no window applies it"), true in both windows.
- **The `records` part is read once, with `start`.** Its marker drops "and again at every group
  boundary"; the threshold was the reason for the second read. The ledger rule "Record entries
  at a group boundary" stays in the part and is known from the first read.
- **The ledger bullet** says "a `handoff` when a group is blocked, written by `apply-status.mjs
  handoff --block`", and points to the `groups` part.
- **The lessons rows.** The two apply rows become `rejected — removed in iteration 26 (#45): no
  change of two windows (85 changes) took a handoff, and its absence cost nothing observable;
  the blocked group's handoff record stays (the round-5 breaker row)`, evidence `—`. The retro
  row becomes `rejected — the threshold is removed (iteration 26); the prompt names no rule
  first`, evidence `—`. The two prose mentions drop the threshold.
- **The waiting list keeps three items**, `fix-round-2-level-up` first. No migration: a sidecar
  built earlier carries its own list.
- **What stays:** `apply-status.mjs handoff`, the `handoff` record and its `blocked` field, the
  `ledger.handoffs` count, the context metrics and archive's compaction signal.
- **Version.** Only the core `adf` changes. It stays 0.22.0 until the release. The entry goes
  under `## [Unreleased]`, `### Removed`, in `CHANGELOG.md`.
- **The issues.** The last commit closes #45. #31 moves to iteration 33; the roadmap row 26 says
  so.

## Non-goals

- The blocked group's `handoff` record and `apply-status.mjs handoff`.
- A new trigger for a fresh session.
- The context metrics and the other waiting items.
- #31, review dispatches scaled to the change: iteration 33.

## Steps

1. `apply.md`: remove the paragraph, change the `records` marker and the ledger bullet. In the
   same step, the two `docs/lessons/apply.md` rows become `rejected`, since their evidence cites
   the removed text. `docs/guide/cycle/apply.md`, "How it resumes", drops the handoff sentence.
   `npm test` green.
2. `schema/retro-waiting.json` loses `handoff-threshold`; `schema/prompts/retro.md` loses the
   sentence. `window.spec.mjs` (three items, `fix-round-2-level-up` first, the title without
   the threshold) and `retro.spec.mjs` (the ids, the two refusal messages) follow. The
   `docs/lessons/retro.md` row becomes `rejected`; the prose of `docs/lessons/metrics.md` and
   `docs/lessons/retro.md` drops the threshold. No guide page changes. `npm test` green.
3. `docs/roadmap.md`: row 26 names #45 alone and says that #31 moves to iteration 33 (row 33
   itself is written by iteration 29's branch, and iteration 33 names #31 there). `CHANGELOG.md` entry under
   `## [Unreleased]`. The `## Result` section of this record. `npm test` green.

Every step ends with `npm test` green.

## Result

Built on the branch `refactor/26-handoff-threshold`. Nothing is released.

- **Step 1, the rule.** The paragraph "Handoff instead of mid-apply compaction." left
  `apply.md`. The `records` marker names one read, with `start`. The ledger bullet says that a
  blocked group writes the `handoff`. The two `docs/lessons/apply.md` rows became `rejected`. The
  guide's "How it resumes" lost the handoff sentence. Commit `d48d72f`.
- **Step 2, the waiting item.** `retro-waiting.json` holds three items, `fix-round-2-level-up`
  first. The retro prompt lost its sentence. `window.spec.mjs` and `retro.spec.mjs` follow. The
  `retro.md` row became `rejected`, and the prose of `metrics.md` and `retro.md` dropped the
  threshold. Commit `b8c7905`.
- **Step 3, the records.** The roadmap row 26 names #45 alone and says that #31 moves to
  iteration 33. The changelog has a `### Removed` entry. This section. The commit that adds it.

`npm test` ran green at each step: 1988 pass, 0 fail, 5 skipped (the origin and OpenSpec
checks). `check-lessons` reported no error.

