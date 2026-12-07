# Iteration 31 — Verify signal

## Goal

Fix the three open defects that take the signal out of the verify verdict: #73, #50 and #30.
After this iteration, `PASS WITH WARNINGS` means "something the developer must read", and a
finding the flow can act on is acted on by script.

## Intent

In a usage project's window of 2026-12-02 (adf 0.22.0), every passing verify read `PASS WITH
WARNINGS` (#73). Three warnings came on every change: the `deltas` check at `needs sync`, which is
the normal state of a change before archive; a `test-record` count warning for a type check
(`tsc`), whose command prints no count; and a `c4` doc drift. The verdict told the reader
nothing.

Nothing acted on a warning. A c4 doc drift in source code came back as a review finding and cost
a fix dispatch and a second review round (#50). In another change the orchestrator fixed the
drift lines itself under a deviation ("Do not implement a task yourself"), because only a `FAIL`
reopens apply. A path of a new mechanism that no test exercised was a warning too, and the review
returned no finding for it (#30).

Iteration 26 parked #50 and #30 as design decisions. The developer's order of 2026-12-07 moved
them here. The developer is away, so the calls below are the designer's.

## What exists (checked 2026-12-07, at 998e42b)

- **The verdict** (`lib/verify.mjs` `computeVerdict`). A section has one of four verdicts,
  `VERDICTS`: `pass`, `warn`, `fail`, `not-run`. Any `warn`, or a failure that a ruling accepted,
  makes the verdict `PASS WITH WARNINGS`. `extensionChecks` checks a plugin's verdict against the
  same list. `lib/metrics-records.mjs` `readVerify` collects the warnings, and
  `removalCandidates` reads three `pass` in a row (`QUIET_RUN`) as a quiet check.
- **Deltas** (`lib/verify.mjs` `checkDeltas`). `needs sync` returns `warn`, "needs sync, expected
  before archive"; `conflict` fails. Every change with a delta spec is at `needs sync` until
  archive merges it.
- **Test counts.** `lib/suite.mjs` `countsOf` reads the node:test or TAP, Jest and Vitest
  summaries, and gives null for any other output. `runCovering` writes it into the test-run
  record. `lib/reply.mjs` `implFacts` reads the reply's last run by its stamp: a done reply's last
  run must pass and count more than zero tests, and `counts: null` is a script concern, so the
  status is `DONE_WITH_CONCERNS`. `lib/verify.mjs` `reconcileCounts` reads the same last run of
  each accepted `impl` and `fix` reply: `counts: null` gives "the covering run ... printed no
  count line", and `checkTestRecord` turns any count warning into `warn`. A type check after the
  tests is the last run, so both fire although an earlier run of the reply counted the tests.
  `lib/reply.mjs` holds no c4 code: the "c4/test-record concern" of the triage is this count
  concern.
- **c4** (`lib/verify-reply.mjs` `c4.compute`, `schema/verify-c4.schema.json`). A finding of a
  `FAIL_KINDS` kind fails. A finding of a `WARN_KINDS` kind (`doc-drift`, `prose-edit-unstated`,
  `decision-untraced`, `requirement-contradicts-decision`), a prose edit with no reason and an
  `exercised` entry with `exercisedBy: null` warn. The reply carries no patch. Its prompt's Files
  in scope (`scripts/dispatch.mjs`, the verify branch of `prompt`) are the change's `design.md`,
  `specs/`, `tasks.md`, `plan.md` and `<verify>/developer.txt` when it exists.
- **c8 and the skill edit.** A CONFIRMED c8 item fails and carries a patch. `recordVerifyReply`
  checks each patch (`git apply --check`, alone and joined; paths under `.claude/skills/`; its own
  skill file) and joins them into `<verify>/c8.diff`. After the developer's approval,
  `lib/verify.mjs` `skillEdit` applies it, commits it, writes a `skill-edit` ledger record and runs
  the checks again, without the suite. `checkOutOfPlan` exempts the skill files of a recorded skill
  edit.
- **The test record** (`checkTestRecord`). Any commit outside the change directory after the
  record makes it stale and fails the check. A skill-edit commit counts too, so after a skill edit
  the record reads stale until `verify.mjs run --suite` runs again.
- **The verify session** (`runChecks`). A run at a moved HEAD clears `<verify>`, unless every new
  commit is one no review reads (`lib/review-state.mjs` `onlyOutsideReview`: the change directory
  and the review filter, `**/*.md` among its defaults in `lib/review.mjs` `DEFAULT_EXCLUDE`). A
  commit to a source file clears the c4 and c8 sections.
- **After the verdict.** `plan.mjs reopen` opens an apply round only on a committed `Verdict:
  FAIL`; `apply.md` sends `PASS WITH WARNINGS` to the review. Iteration 14, D29: "its warnings go
  to the review". Only one place does that: `review.md` step 2 reads `## Exercised and not
  exercised`, and only for a tool the change adds. `preflight --phase review` refuses a commit
  after the verify record outside the change directory. `skills/apply/SKILL.md` says "Do not
  implement a task yourself". `plan.mjs added` writes an "Added during apply" line only for a file
  whose commits name an owner task, or with `--task`.
- **The English check** (`plugins/adf-english-check/scripts/lib/english.mjs`
  `CORE_COMMIT_SCRIPTS`). It knows `verify.mjs assemble --commit` and `verify.mjs skill-edit` among
  the core scripts that commit.
- **The lessons** (`docs/lessons/verify.md`). Five rows cite the text and the tests this
  iteration changes: check 3 and "Needs sync" (lines 73 and 74), the doc drift (line 77), the
  count reconcile (line 99) and "Exercised and not exercised" (line 140). `check-lessons.mjs` in
  `npm test` checks each citation.

## Approaches

The common question of the three issues: what acts on a verify warning.

- Picked: a rule per warning kind, applied by script. An expected state is no warning. A finding
  the flow can fix fails, or verify fixes it itself before the record. What stays a warning is for
  the developer to read, and no step acts on it.
- Rejected: every warning opens work, an apply round or a debt entry. The debt store would fill
  with expected states, and archive refuses an unresolved entry.
- Rejected: every warning goes to the review as input (D29's wording). See #50 below.

Per issue:

- **#73, part 1 (deltas).** Picked: `needs sync` is a `pass`, and its summary keeps the state and
  the capabilities. Rejected: a fifth verdict, `info`. It changes `VERDICTS`, which the
  `verify-check` hook shares with every plugin, and the display, the record and the metrics, for
  one check.
- **#73, part 2 (no count line).** Picked: a reply's count comes from its last run that printed a
  count line. A run with no count line is a warning only when no run of the reply printed one.
  Rejected: a settings key that lists the commands that print no count; every project must keep it
  current, and a missed command still warns. Rejected: a list of tool names (`tsc`, `mypy`); a
  wrapper such as `npm run typecheck` hides the tool. Rejected: an empty output as "prints no
  count"; a package manager's banner fills the output.
- **#73, part 3, and #50 (doc drift).** Picked: verify's own doc fix, built like c8's skill edit.
  The c4 reply gives a patch for each doc drift it can fix. The script checks the patch, and
  `verify.mjs doc-edit` applies and commits it before the record, with no approval. Rejected: the
  issue's literal form, where the orchestrator edits the doc and records "Added during apply";
  the model then edits files and judges "doc only" itself, and `plan.mjs added` refuses a file
  that no task touched. Rejected: #50's option 2, the review gets the drift as a known item; the
  fix still costs a fix dispatch and a re-review round, while a fix in verify lands before review
  round 1 reads the range. Rejected: a `FAIL` for a doc drift; an apply round is a large cost for
  a comment. Rejected: an approval per edit, as for c8; a headless run stops at it, and the review
  reads the commit.
- **#30 (unexercised path).** Picked: the issue's option 2, with the reason its Expected allows.
  `exercisedBy: null` fails, unless a line of the change's files records why no test can cover the
  path; with that line, it warns. The plan instruction asks for that line. Rejected: option 1's
  plan gate; a script cannot find a mechanism path in a plan, and a judgement gate adds a dispatch
  to every propose. Rejected: option 3, the reviewer rates each path; a judgement where a script
  can decide, the benchmark's review returned no finding, and a review fix writes no test by plan.
  Rejected: a plain `fail` with no reason field; a path that only hardware can run would then need
  a ruling on the whole of c4 in every change.

## Decisions

The designer's calls; the developer was not available.

- **The warning kinds.** After this iteration each verify warning kind has one rule:

  | Source | Before | After |
  |---|---|---|
  | `deltas`, `needs sync` | warn | `pass`; the summary names the capabilities |
  | `specs-base`, no `specs-base.json` (a change older than the snapshot) | warn | warn |
  | `test-record`, a run with no count line, another run of the reply counted | warn | none |
  | `test-record`, no run of a reply counted, or a reply names no run | warn | warn |
  | `test-record`, a run counts more tests than the apply record | warn | warn |
  | `out-of-plan`, a Files bullet it cannot read | warn | warn |
  | `ext:<plugin>:verify-check`, the plugin is absent | warn | warn |
  | `c4`, `doc-drift` with a patch | warn | verify applies it before the record; a declined edit is a warning |
  | `c4`, `doc-drift` with no patch | warn | warn |
  | `c4`, `decision-untraced`, `requirement-contradicts-decision`, `prose-edit-unstated`, an edit with no reason | warn | warn |
  | `c4`, `exercisedBy: null`, no recorded reason | warn | `fail` |
  | `c4`, `exercisedBy: null`, a recorded reason | none | warn |
  | `c8`, PLAUSIBLE | warn | warn |
  | a failure that a ruling accepted | counted as a warning | unchanged |

  `verify.md` (the instruction) states that a warning opens no work and is for the developer.
  D29's "its warnings go to the review" is replaced by this rule; the review stage gets no new
  input.
- **#73, part 1.** The summary stays `needs sync, expected before archive: <capabilities>`, now
  under `PASS`. A `conflict` still fails. Cost accepted: `deltas` can become a removal candidate
  of the retrospective after three passing changes, as `tree` and `worktrees` can.
- **#73, part 2.** One helper in `lib/suite.mjs`, `lastCounted(runs)`: the last run whose
  `counts` is not null. `implFacts` and `reconcileCounts` both use it.
  - A done reply's last run must pass, as today.
  - With no counted run, the reply gets the concern and verify the warning: "no covering run
    printed a count line, so what it ran is unconfirmed".
  - A counted run that is not the last one must pass with a total above zero. A failed one
    refuses the reply: "the last run that counted tests, `<file>`, failed". Today that case is a
    concern; a done reply whose tests failed is not done.
  - `result.tests.counts` and the comparison with the apply record read the counted run.
- **#30, the reason.** Each `exercised` entry gets a required `untestable`: null, or `{ reason,
  where: { file, line } }`. The rules:
  - A path that a test or a recorded run exercised has `untestable: null`; anything else refuses
    the reply.
  - `where.file`, relative to `<root>`, is a file of the c4 prompt's Files in scope: the change's
    `design.md`, `plan.md`, `tasks.md`, a file under its `specs/`, or `<verify>/developer.txt`.
    `where.line` is a line of that file. Anything else refuses the reply.
  - `exercisedBy: null` with `untestable: null` fails: "nothing exercised `<mechanism>`:
    `<path>`, and no file records why no test can". With a reason it warns.
  - The record renders "not exercised, no recorded reason (failure)" or "not exercised:
    `<reason>` (`<file>:<line>`) (warning)".
  - The remedies, in `verify.md`: an apply round whose task adds the test (`plan.mjs reopen`); a
    check run with the developer (`verify.mjs developer`), which makes c4 run again; the
    developer's reason written in `design.md`, then `verify c4` again; or a ruling on `c4`.
  - The plan instruction (`schema/instructions/plan.md`): a step that checks a path by reading,
    with no test, states on its line why no test can cover it, such as real hardware or a live
    environment. "By reading" alone is no reason. No gate checks it.
- **#50 and #73, part 3, the patch.** A `doc-drift` finding takes an optional `patch`, a unified
  diff of its stale side. The checker refuses the reply when:
  - a finding of another kind carries a patch;
  - a path of the patch is not a file of the finding's `where`;
  - a path lies under `adf/` or `.claude/skills/`, except the change's own `design.md` (the specs
    are archive's, the records are the scripts', the skills are c8's);
  - the patch fails `git apply --check` in `<root>`, alone or joined with the others.

  A refused reply is retried once, as today. A drift with a patch goes to a new list, `fix`, not
  to `warn`; the c4 verdict reads `fail` and `warn` only. `recordVerifyReply` joins the patches
  into `<verify>/c4.diff`, as for c8. The prompt asks for a patch only when the agent can write
  one that applies; a drift with none stays a warning.
- **#50 and #73, part 3, the edit.** `verify.mjs doc-edit --change <name> --message
  "<type(scope): description>" [--root <dir>]`:
  - It refuses a tree that holds a change, a c4 section with no `fix` item, and a diff that no
    longer applies; nothing is written then.
  - It applies `<verify>/c4.diff`, commits its files alone, and writes the scripted ledger record
    `doc-edit` with `sha`, `reply` (the c4 reply file) and `files`.
  - It runs the checks again and, on a stale test record, the suite, as `verify.mjs run --suite`
    does; the orchestrator waits for it by the same rule. Cost accepted: a doc edit outside the
    change directory makes the suite run again in verify, since a test may read a document.
  - The commit message is the orchestrator's, as for `skill-edit`. All patches or none: there is
    no `--diff-file`.
- **#50 and #73, part 3, the session and the verdict.**
  - A commit that a `doc-edit` record names keeps the verify session, as a commit no review reads
    does, so the c4 and c8 sections stay.
  - `checkOutOfPlan` exempts the files of a doc-edit commit. No "Added during apply" line is
    written: the ledger record and the record's c4 section name the edit.
  - `computeVerdict` refuses while a c4 section has `fix` items, no `doc-edit` record names its
    reply, and no ruling on `doc-edit` was recorded after the reply was accepted. The refusal
    gives the `doc-edit` command and the ruling command.
  - A decline is the developer's ruling, `ledger.mjs ruling --check doc-edit --reason`. With it,
    c4 shows "doc edits declined by the developer: `<reason>`" and counts as a warning.
  - `assemble` adds `**Doc edits:**` to the c4 section: each commit with its files, the decline,
    or none. The template gets no new heading.
  - No developer approval is asked: the edit is doc text or a comment, and review round 1 reads
    the commit with the rest of the range.
- **The skill edit, found while checking.** `verify.mjs skill-edit` also runs the suite on a stale
  record, as `doc-edit` does, so an approved skill edit no longer leaves a failing `test-record`.
- **The English check.** `adf-english-check` 0.9.0 recognises `verify.mjs doc-edit`: it checks the
  files of `<root>/.superpowers/sdd/<change>/verify/c4.diff` and the lines the diff adds, as it
  does for `skill-edit --diff-file`.
- **Version.** The core `adf` stays 0.22.0 until the release. `adf-english-check` goes to 0.9.0
  (its plugin manifest, its marketplace entry, then `node scripts/manifests.mjs`). The entries go
  under `## [Unreleased]` in `CHANGELOG.md`.

## Non-goals

- A plan gate for an untested mechanism path (#30, option 1): a script cannot find such a path.
- The verify warnings as review input (#50, option 2; #30, option 3).
- A debt entry or an apply round opened by a warning.
- A patch for the other drift kinds: which side is right is the developer's call.
- A ruling on one item of c4. A ruling on `c4` accepts every failing item of it, and rulings stay
  for the whole change, as today.
- An exemption from the test-record staleness for a doc-only commit.
- Runners whose summary `countsOf` cannot read (pytest, Go, Mocha): their runs still print no
  count line for the script. Their parsers are separate work.

## Depends on

- Iteration 30, before this one: #69 makes the task review map each acceptance item to a covering
  test, so fewer paths reach verify unexercised under the new `fail`.
- Iteration 14 (D29, the apply round after a verify `FAIL`) and iteration 10a (the c4 and c8
  replies under their schemas).

## Steps

1. **#73, part 1.** `checkDeltas` returns `pass` for `needs sync`. The `deltas` bullet of
   `schema/instructions/verify.md`; the lessons rows on check 3 and "Needs sync"; the `deltas` row of
   `docs/guide/cycle/verify.md`. Test: `verify.spec.mjs`, the deltas test, renamed to say it
   passes a capability still to sync and fails one archive cannot merge.
2. **#73, part 2.** `lastCounted` in `lib/suite.mjs`; `implFacts` and the header of
   `lib/reply.mjs`; `reconcileCounts`. The last-run sentence of `schema/prompts/implementer.md`;
   the concern list of `apply.md`; the test-count paragraph of `verify.md`; the lessons row on the count reconcile; one
   line on count warnings in `docs/guide/cycle/verify.md`. Tests: `reply.spec.mjs` and
   `verify.spec.mjs`, three cases each: a run with no count line after a counted run (no concern,
   no warning), only runs with no count line (a concern, a warning), and a failed counted run
   before a passing run with no count line (refused).
3. **#30.** `untestable` in `schema/verify-c4.schema.json`; the c4 `check` and `compute` and the
   header of `lib/verify-reply.mjs`; `c4Lines` in `lib/reply-render.mjs`. The c4 bullets and the
   verdict paragraph of `verify.md`, and the same text in the verbatim block of
   `schema/prompts/verify-c4.md`; the new rule in `schema/instructions/plan.md`; the lessons row on "Exercised and not
   exercised".
   `docs/guide/cycle/verify.md` (what c4 fails on) and `docs/guide/cycle/propose.md` (the plan
   rule). Tests: `verify.spec.mjs` (a path with no reason fails, a cited reason warns, a citation
   outside the files in scope or past the file's end refuses, a reason on an exercised path
   refuses), `replies.spec.mjs` (the schema fixture), `reply-render.spec.mjs`.
4. **#50 and #73, part 3.** The `patch` field; the patch checks, the `fix` list and `c4.diff` in
   `lib/verify-reply.mjs`; the scripted `doc-edit` record in `lib/ledger.mjs`; in
   `lib/verify.mjs`, `docEdit`, the session rule of `runChecks`, the exemption of
   `checkOutOfPlan`, the refusal and the decline in `computeVerdict`, `resolutionCommands`,
   `renderReport` and `assemble`; the `doc-edit` command and the suite after `skill-edit` in
   `scripts/verify.mjs`. The doc-edit rule in `verify.md` and `verify-c4.md`; step 5 of
   `skills/verify/SKILL.md`; the lessons row on the doc drift; `docs/guide/cycle/verify.md` (the steps, what it
   writes and commits, how it resumes). Tests: `verify.spec.mjs` (each refused patch; the joined
   `c4.diff`; the verdict refuses while an edit waits; `doc-edit` commits, records, keeps the
   session, exempts its files from `out-of-plan` and runs the suite on a stale record; a decline
   reads as a warning; `skill-edit` runs the suite on a stale record), `ledger.spec.mjs`.
5. **The English check.** `CORE_COMMIT_SCRIPTS` and the diff-file rule in `english.mjs`; the
   version 0.9.0; the table of `docs/guide/plugins/adf-english-check.md`. Test: `hook.spec.mjs`,
   `verify.mjs doc-edit` checks the files of `c4.diff` and the lines it adds.
6. `CHANGELOG.md` entries under `## [Unreleased]`; row 31 of `docs/roadmap.md` names this record;
   the `## Result` section of this record.

Every step ends with `npm test` green.

## Result

Built on the branch `fix/31-verify-signal`. Nothing is released.

### What each defect became

- **#73, part 1, `deltas`.** `needs sync` passes, and its summary still names the capabilities.
  A verify warning opens no work: it is for the developer to read. Commit `1020f89`.
- **#73, part 2, the test count.** A reply's count comes from its last covering run that printed
  a count line (`lastCounted`). A run with no count line after it adds no concern and no warning;
  a reply none of whose runs printed one gets both. A done reply whose last counted run failed, or
  ran no test, is refused. Commits `2ac4d4b`, and `2666b1c` for the tests with two counted runs.
- **#30, a path nothing exercised.** `verify c4` fails it, unless the reply cites a committed
  line of the change's files that records why no test can cover it; then it warns. The plan
  instruction asks a step checked by reading to state that reason on its line. Commits `d3636d5`,
  `39ae3a8`.
- **#50 and #73, part 3, the doc drift.** A `doc-drift` whose stale side the c4 agent can fix
  carries a patch. The script checks it and joins the patches into `c4.diff`; `verify.mjs
  doc-edit` applies and commits them before the record, with no approval, and the verdict waits
  for it or for the developer's decline. `adf-english-check` 0.9.0 checks the files and the lines
  of `c4.diff`. The final fix wave hardened the command: it trusts no file on disk, the guard
  takes only text edits of tracked files, a failed commit reverses the patch, and the record names
  the doc edits of the session. Commits `f2e13a6`, `98f75dd`, `fbe1c37`, `38623c7`, `2666b1c`.
- **The skill edit, found while checking.** `verify.mjs skill-edit` runs the suite on a stale
  record, as `doc-edit` does. Commit `4647026`.

### Checks run

`npm test` runs the unit tests, `check-lessons`, `check-release` and `check-guide`. All pass, with
the 5 expected skips, after each step and after the final fix wave. The diff against `main` holds no
host path and no usage project name.

### Decided during the build

The plan's rulings that changed or settled the design's text:

- Ruling 2: the verify spec tests the third count case as the record comparison, since a failed
  counted run refuses the reply before verify reads it.
- Ruling 3: one concern text, `NO_COUNT_LINE` in `lib/suite.mjs`, for the reply, verify and the
  parity tool.
- Ruling 4: a failed counted run before the last run refuses with its file; a total of 0 refuses;
  `result.tests.result` reads the last run, `result.tests.counts` the counted run.
- Ruling 5: the Files in scope have one source, `c4Scope`, for the prompt and the checker.
- Ruling 6: every path is compared relative to `<root>`, so `./lib/a.mjs` is `lib/a.mjs`.
- Ruling 7: the record's texts carry no literal backticks.
- Ruling 8: the c4 summary names the doc edits after `warns:`, since a pass would hide them.
- Ruling 9: the doc edit answers the c4 section's `reply` file; the record joins its files with `,`.
- Ruling 10: a decline counts when it is the latest ruling on `doc-edit` and not older than the last
  accepted c4 reply; then c4 reads `warn`.
- Ruling 11: the refusal names `docEditCommand` and `declineCommand`.
- Ruling 12: `onlyOutsideReview` takes the doc-edit shas as `keep`, so a doc-edit commit keeps the
  session.
- Ruling 13: the suite after an edit runs in the CLI (`afterEdit`), not in the lib.
- Ruling 15: the apply instruction no longer sends a `PASS WITH WARNINGS` to the review's fix loop.
- Ruling 16: the template gets the label `**Doc edits:**`, not a heading.
- Ruling 17: the parity class `needs-sync-warn` becomes `needs-sync-pass`.

Rulings 1, 14 and 18 changed nothing in the design: no drift at HEAD, the order of the tasks, and
the guide's `sources:`.

Rulings made during the build:

- R1 (Task 3): an `untestable` citation of a change file with uncommitted changes is refused, and
  so is an absolute `where.file`. The remedy commits the reason, runs `verify.mjs run` and
  dispatches `verify c4` again.
- The final review: a doc patch edits no path whose first segment starts with a dot (`.claude/`,
  `.github/`, `.husky/`, a root dotfile). A doc edit never touches agent, hook, permission or CI
  configuration. The `adf/` rule stays: only the change's own `design.md`.
- The final review: each path of a doc patch is a tracked file by its exact name (`git ls-files`,
  case by case), and the patch makes no creation, deletion, rename, copy, mode change or binary
  edit. A patched finding gives no absolute `where`. `doc-edit` checks the section against the last
  accepted c4 reply, refuses a reply a `doc-edit` record names, and requires `c4.diff` to equal the
  reply's patches joined; the guard runs again before the write.

Deferred:

- Long lines after inserted sentences: `verify.md:44,48` and `apply.md:578`.
- The `+++` target regex appears twice in `english.mjs`.
- The `implRun` stamp of `verify.spec.mjs` takes its seconds from the run index alone: a tenth run
  gives no valid time.
- No test covers the suite run of `skill-edit --diff-file`.
- `docEditsOf` splits `files` on `,`, so a path with a comma breaks.
- `skill-edit` without `--diff-file` applies `c8.diff`, which the English check does not scan.
