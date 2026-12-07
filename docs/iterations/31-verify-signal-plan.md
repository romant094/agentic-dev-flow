# Iteration 31 — Verify signal: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the verify verdict its signal back: `needs sync` passes (#73), a run with no count line after a counted run is no warning (#73), a path nothing exercised fails unless a file records why no test can (#30), and a doc drift the c4 agent can fix is fixed by script before the record (#50, #73).

**Architecture:** `checkDeltas` returns `pass` at `needs sync`. `lib/suite.mjs` gets `lastCounted` and one concern text, `NO_COUNT_LINE`; `implFacts` and `reconcileCounts` read a reply's count from its last counted run. The c4 reply gets `untestable` on each `exercised` entry and an optional `patch` on a `doc-drift` finding; the checker owns the Files in scope (`c4Scope`), refuses a bad citation or a bad patch, and puts a patched drift in a new `fix` list joined into `<verify>/c4.diff`. `verify.mjs doc-edit` applies and commits that diff, writes a scripted `doc-edit` ledger record, keeps the verify session and runs the suite on a stale record; `skill-edit` runs the suite the same way. The verdict refuses while a doc edit waits, unless the developer declined it by a ruling on `doc-edit`.

**Tech Stack:** Node 20+, standard library only, `node:test`, real git repositories in the specs (`host()` of `verify.spec.mjs` and `reply.spec.mjs`, `repo()` of `hook.spec.mjs`).

**Spec:** `docs/iterations/31-verify-signal.md`

## Global Constraints

- Generic only: no names of usage projects, no tracker keys of other projects and no host paths in the plugin code, tests or docs. Test fixtures use generic names.
- Every deterministic step is a script; the model only reasons.
- Each change has tests. Chain `npm test && git commit`, never `;`. Run tests with `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test` (about 2 minutes; 5 skips for ADF_ORIGIN/OPENSPEC_DIST are expected).
- Conventional Commits. Push after each commit. Never force-push. Never `git stash`.
- No `Co-Authored-By` trailer and no tool credit in commits.
- The core `adf` version stays 0.22.0 (it equals the package version until the release); entries go under the existing `## [Unreleased]` heading in `CHANGELOG.md` (subsections Added, Changed, Removed, Fixed in that order; create a missing one). A plugin other than the core that changes gets its own version bump in its `plugin.json` and its marketplace entry, then `node scripts/manifests.mjs`.
- A flow change updates its guide pages in the same commit; `npm test` runs `check-guide`.
- Repository text is in English, in the short controlled style of the existing docs.
- Branch `fix/31-verify-signal` in the main checkout; one pull request into `main`.

Added for this plan:

- `npm test` runs `check-lessons`. Keep every phrase `docs/lessons/*.md` cites in the files this plan changes, in particular:
  - `plugins/adf/schema/instructions/verify.md`: `Test counts are reconciled by count, not by verdict.`, `the counts come from the records, never from a reply's prose`, `Drift between two documents is a warning, with file and line on both sides.`, `A green gate never stands in for a path that ran.`, `No plan task is back-filled for it.`, `an approved skill edit is its own commit`, `No skill file is edited without an explicit approval`, `Run it until no blocking issue remains.`, `The record renders the section from the reply`, `The verdict is computed by script.`, `Each reply is recorded by one call, which writes the section.`, `HEAD moved only by commits under the change's own directory`, `a live environment, real hardware, consent at the time`, `never a rewritten verdict`.
  - `plugins/adf/scripts/lib/verify.mjs`: `export function resolutionCommands`, `function resolveBase`, `if (result.warning) return { verdict: 'warn'` (the `specs-base` check, not `deltas`), `An environment-broken run measured nothing`.
  - `plugins/adf/scripts/lib/reply.mjs`: `with one JSON object under its role's schema in schema/, and the reply states no verdict`, `Commit step does not say none`.
  - `plugins/adf/scripts/lib/ledger.mjs`: every `KINDS` line, `export const RESOLVE_FINDING = …`, `export const sessionOf = …`.
  - `plugins/adf/schema/prompts/implementer.md`: `Run them only through`, `which tests cover a file is your call`, `Name paths in the command relative to`.
  - `plugins/adf/skills/verify/SKILL.md`: `read it before step 2`, `which names the remedy, and write nothing`, `the report carries the next step:`, `Push nothing.`.
  - `plugins/adf/schema/templates/verify.md`: `Hand-edited capability prose`, `Removal accounting`, `Exercised and not exercised`.
  - `plugins/adf-english-check/scripts/lib/english.mjs`: `review.mjs assemble --change <name> --commit: the record`.
  - Spec names: in `verify.spec.mjs` every cited name stays except the one Task 1 renames (`deltas warns on a capability still to sync and fails on one archive cannot merge`, row 73 updated in the same commit); `test-record warns on an impl or fix covering run with no count line, or one the record contradicts`, `skill-edit --diff-file applies the c8 diff with git apply`, `run opens a new session by itself when HEAD moved by code, not by the change record`, `out-of-plan exempts an approved skill edit only for its files under .claude/skills/` and `verdict: warnings, agent sections, and the refusals` keep their names.
- A verbatim block of `schema/prompts/verify-c4.md` must stay word for word in `schema/instructions/verify.md` (`dispatch.spec.mjs`, `every verbatim block of a prompt skeleton is in its instruction`): edit the c4 bullets in both files in the same task.
- `schema/instructions/apply.md` part `dispatch` is 16 135 bytes against the 16 384 limit of `changes.spec.mjs`: Task 2 may add at most 200 bytes there. No sentence of `schema/prompts/implementer.md` may appear in `apply.md` or `skills/apply/SKILL.md` (`the apply instruction and command restate no sentence of an apply prompt skeleton`).
- No new import edge: every import this plan names already exists between the two modules. `lib/suite.mjs` and `lib/verify.mjs` import each other today, so use what one exports from the other only inside function bodies.

## Rulings on what the design leaves open

1. **Drift at HEAD: none in the named functions.** Every file:function the design names (at 998e42b) is unchanged in behaviour at HEAD. Iteration 29 changed `lib/reply.mjs` only in `replyContext` (`dispatchTasks`, `frozenOf`), not in `implFacts`, and touched no verify module.
2. **The verify spec's third count case.** A failed counted run refuses the reply, so verify never reads it. `verify.spec.mjs` tests the third design case as the record comparison instead: a counted run with more tests than the apply record, then a run with no count line, still warns, naming the counted run.
3. **One concern text, `NO_COUNT_LINE`, in `lib/suite.mjs`**, next to `lastCounted`: `'no covering run printed a count line, so what it ran is unconfirmed'`. The concern of `implFacts`, the warning of `reconcileCounts` (as `<name>: <text>`) and `scripts/parity/lib/reply-v1.mjs` `computedDiffers` all use it. Today the parity tool matches the old wording, `printed no count line`, and would lose its `no-count-line` class without notice.
4. **A counted run before the last run.** `passed(counted)` false refuses: `the last run that counted tests, <file>, failed (<how>); a done reply needs a passing run`. A total of 0 refuses: `the last run that counted tests, <file>, ran no test`. When the counted run is the last run, today's two messages stay. `result.tests.result` still reads the last run; `result.tests.counts` reads the counted run. `reconcileCounts` reads the record of every run of the reply; an unreadable one gives today's warning and skips the reply.
5. **The Files in scope have one source.** `lib/verify-reply.mjs` `c4Scope(root, change)` gives today's list of `scripts/dispatch.mjs` (design.md, specs/, tasks.md, plan.md, developer.txt when it exists). The prompt and the checker of `untestable.where` both read it.
6. **Paths are compared relative to `<root>`.** `untestable.where.file`, a finding's `where[].file` and a patch path are each normalised with `relative(root, resolve(root, p))` before a comparison, so `./lib/a.mjs` equals `lib/a.mjs`. The c4 prompt asks for paths relative to `<root>`.
7. **The texts in the design's quotes carry no literal backticks.** The record renders `not exercised: needs a live board (adf/changes/add-x/plan.md:1) (warning)`, as the findings render `file:line` today. The fail text is `nothing exercised <mechanism>: <path>, and no file records why no test can`. With a reason, the warn text stays today's `nothing exercised <mechanism>: <path>`.
8. **A doc edit in the summary.** A pass c4 with `fix` items would hide them, so `summaryOf` adds a part `doc edits: <items joined by '; '>` after `warns:`.
9. **The reply a doc edit answers is the c4 section's `reply` file.** `replyFile` gives each dispatch a file of its own (`verify-c4.json`, `verify-c4-2.json`), so the file names the accepted reply. The `doc-edit` record keeps it, and its `files` field is the committed paths joined by `,`.
10. **The decline.** It counts when `ruling --check doc-edit` is the latest ruling on that id and its `at` is not before the `at` of the last accepted `verify c4` event of the session (the event `unbackedSection` reads). Then a `pass` c4 reads `warn` (display `WARN`), any c4 summary gets `; doc edits declined by the developer: <reason>`, and the check carries `declined: <reason>`.
11. **The refusal names two commands.** `resolutionCommands` takes `docEdit` and returns `docEditCommand` and `declineCommand`, null without it. `needsRuling` is unchanged: a doc edit is not a check that was not run.
12. **The session rule.** `lib/review-state.mjs` `onlyOutsideReview(root, change, from, { keep = [] } = {})` counts a commit whose sha is in `keep` as one no review reads. `runChecks` passes the shas of the `doc-edit` records.
13. **The suite after an edit lives in the CLI.** `scripts/verify.mjs` `withSuite` already runs it for `run --suite`. A helper `afterEdit(root, change, edit)` returns `{ ...edit, run: withSuite(root, change, edit.run) }`, used by `skill-edit` (Task 4) and `doc-edit` (Task 5). The edit's own `ok` stays true; the run's result is under `run`. The lib's `skillEdit` and `docEdit` do not run the suite.
14. **The skill-edit suite is its own task (4),** before the doc edit: a reviewer can judge it alone, and Task 5 reuses its helper.
15. **The apply instruction keeps no trace of D29.** `apply.md` (part `finish`) says a `PASS WITH WARNINGS` record "goes to the review, whose fix loop takes defects". Task 1 rewrites it to the new rule, and lessons row 137 drops "its warnings go to the review".
16. **The template gets a label, not a heading:** `**Doc edits:**` under `## Design and specs coherence`, as `assemble` renders it.
17. **Parity.** The c4 replies of `scripts/parity/lib/replay-replies.mjs` and `replay-drive.mjs` carry `exercised: []` and no patch, so the new checks never fire there. `scripts/parity/origin-verify-history.mjs` explains a deltas difference `needs-sync-warn` (the record passed, the port warned); after Task 1 the opposite case appears. Task 1 renames the class to `needs-sync-pass`. That tool has no spec and runs only against the origin (`npm run parity`).
18. **Guide pages.** `docs/guide/cycle/verify.md` gains `plugins/adf/scripts/lib/verify-reply.mjs` in its `sources:` (Task 3); `docs/guide/cycle/propose.md` gains `plugins/adf/schema/instructions/plan.md` (Task 3).

## Review Focus

1. A `where` path spelled `./lib/a.mjs` against a patch path `lib/a.mjs`, and an `untestable.where.file` spelled `./adf/changes/add-x/tasks.md`: both accepted (Task 3, Task 5 assertions).
2. A patch on the change's own `design.md` is accepted; one on another change's `design.md` is refused by the `adf/` rule (Task 5, `c4: a doc-drift patch edits only files of its finding …`).
3. A citation of the last line of a file with no final newline is accepted, and the line after it is refused (Task 3, `c4: a path nothing exercised fails …`).
4. A decline recorded before a newer c4 reply with patches does not cover that reply: the verdict refuses again (Task 5, `verdict: a waiting doc edit refuses …`).
5. `doc-edit` after `verify.mjs developer` removed the c4 section, while `c4.diff` is still on disk: refused, nothing written (Task 5, `doc-edit commits the c4 patches alone …`).

---

### Task 1: `needs sync` is a pass, and a warning opens no work (#73, part 1)

**Files:**
- Modify: `plugins/adf/scripts/lib/verify.mjs:232` (`checkDeltas`)
- Modify: `plugins/adf/schema/instructions/verify.md:47-48,58-60`, `plugins/adf/schema/instructions/apply.md:577-578`
- Modify: `docs/guide/cycle/verify.md:33,57`, `docs/lessons/verify.md:73,74,137`, `CHANGELOG.md` (`### Fixed`)
- Modify: `scripts/parity/origin-verify-history.mjs:50,281-283`
- Test: `plugins/adf/scripts/__tests__/verify.spec.mjs:213-225`

**Interfaces:**
- Produces: `checkDeltas` returns `{ verdict: 'pass', summary: 'needs sync, expected before archive: <capabilities>', text }` when no capability conflicts and one needs sync. `conflict` still fails.

- [ ] **Step 1: Write the failing test.** Rename `deltas warns on a capability still to sync and fails on one archive cannot merge` to `deltas passes a capability still to sync and fails one archive cannot merge`. Its first verdict assertion becomes `'pass'`; the summary and output assertions stay. In `docs/lessons/verify.md` row 73, replace the old test name with the new one.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/verify.spec.mjs`. Expected: the renamed test fails (`warn` is not `pass`).
- [ ] **Step 3: Implement** the Interfaces block. Then the text:
  - `verify.md:47-48`: after "`not-run`, which is not a pass." add `A warning opens no work: it is for the developer to read, and no step acts on it.`
  - `verify.md:58-60`, the `deltas` bullet: `` `needs sync` is expected before archive, which merges the deltas: a pass whose summary names the capabilities, not a warning. ``
  - `apply.md:577-578` (part `finish`): replace "a `PASS WITH WARNINGS` record goes to the review, whose fix loop takes defects." with "a `PASS WITH WARNINGS` record opens no round: its warnings are for the developer to read, and the review comes next."
  - `docs/guide/cycle/verify.md`: the `deltas` row reads `The delta of each capability against its main spec. \`needs sync\` passes: archive merges the deltas.` Under `## The verdict`, add `A warning opens no work: it is there for you to read.`
  - Lessons row 74: decision `changed — since iteration 31 \`needs sync\` is a pass whose summary names the capabilities: it is the normal state before archive, and a warning is for the developer to read (#73).`; its evidence phrase becomes `is expected before archive, which merges the deltas: a pass whose summary names the capabilities, not a warning.` Row 73: append to its decision `; since iteration 31 \`needs sync\` is a pass`. Row 137: replace "`PASS WITH WARNINGS` opens none, its warnings go to the review." with "`PASS WITH WARNINGS` opens none. Since iteration 31 a warning opens no work and is for the developer to read; the review gets no verify warning as input (#73)." and add the evidence item `` `plugins/adf/schema/instructions/verify.md`: `A warning opens no work` ``.
  - `origin-verify-history.mjs`: the header line of `needs-sync-warn` becomes `needs-sync-pass     the record warned on a pending delta; the port passes it, the normal state before archive (iteration 31)`. The code labels the difference `needs-sync-pass` when the record says `warn`, the port says `pass` and its summary starts with `needs sync`.
  - `CHANGELOG.md`, `### Fixed`, below the tree guard line of iteration 29 and above the `adf-jira` lines: `- Verify's \`deltas\` check passes a capability at \`needs sync\`, the normal state before archive; its summary still names the capabilities. Before, every change with a delta spec read \`PASS WITH WARNINGS\`. A verify warning opens no work: it is for the developer to read.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/verify.mjs plugins/adf/scripts/__tests__/verify.spec.mjs plugins/adf/schema/instructions/verify.md plugins/adf/schema/instructions/apply.md docs/guide/cycle/verify.md docs/lessons/verify.md scripts/parity/origin-verify-history.mjs CHANGELOG.md && git commit -m "fix(adf): verify passes a delta at needs sync, the normal state before archive (#73)" && git push`.

### Task 2: A reply's count comes from its last counted run (#73, part 2)

**Files:**
- Modify: `plugins/adf/scripts/lib/suite.mjs:546-611` (add `NO_COUNT_LINE` and `lastCounted` after `countsOf`)
- Modify: `plugins/adf/scripts/lib/reply.mjs:36-43,79,248-254,288` (header, import, `implFacts`, `impl.compute`)
- Modify: `plugins/adf/scripts/lib/verify.mjs:283-313` (`reconcileCounts` and its comment)
- Modify: `plugins/adf/schema/prompts/implementer.md:23-25`, `plugins/adf/schema/instructions/apply.md:253`, `plugins/adf/schema/instructions/verify.md:125-131`
- Modify: `scripts/parity/lib/reply-v1.mjs:31,331`
- Modify: `docs/guide/cycle/verify.md:40`, `docs/lessons/verify.md:99`, `docs/lessons/apply.md:99`, `CHANGELOG.md` (`### Fixed`)
- Test: `plugins/adf/scripts/__tests__/suite.spec.mjs`, `plugins/adf/scripts/__tests__/reply.spec.mjs:208-228` (and a new test), `plugins/adf/scripts/__tests__/verify.spec.mjs:105-113,289-309` (and a new test), `scripts/parity/__tests__/reply-v1.spec.mjs`

**Interfaces:**
- Produces, in `lib/suite.mjs`:
  - `export const NO_COUNT_LINE = 'no covering run printed a count line, so what it ran is unconfirmed'`
  - `lastCounted(runs: Array<{ counts: object | null }>) -> run | null`: the last element whose `counts` is not null.
- `implFacts` (a done reply, after today's commit check): (1) the last run fails: refused, today's text; (2) `counted = lastCounted(runs)` is null: the concern `{ text: NO_COUNT_LINE, file: last.file, source: 'script' }`; (3) `counted !== last` and not `passed(counted)`: refused, Ruling 4 text; (4) `counted.counts.total === 0`: refused, today's text when `counted === last`, else Ruling 4 text. `impl.compute`: `tests.counts` is `counted?.counts ?? null`; `tests.result` reads `last` as today.
- `reconcileCounts` per accepted reply: no run and DONE: today's warning; else read each run's record (an unreadable one: today's warning, skip the reply); no counted run: `<name>: NO_COUNT_LINE`; a counted run with more tests than the record: today's text, naming the counted run's file.

- [ ] **Step 1: Write the failing tests.**
  - `suite.spec.mjs`, `lastCounted gives the last run whose counts are not null, or null`: `lastCounted([{ counts: a }, { counts: null }])` is the first element; `lastCounted([{ counts: null }])` and `lastCounted([])` are null.
  - `reply.spec.mjs`, `the count comes from the last run that printed a count line: a later run with none adds no concern, only uncounted runs add one, and a failed or empty counted run is refused`. One `host()` and one commit `sha` of `src/a.mjs`; each run through `covering(root, 'T1 impl', mode, now)` with rising `now` values:
    - `[pass, none]`: `errors` `[]`, `status` `DONE`, `concerns` `[]`, `tests.counts` `{ pass: 1, fail: 0, skipped: 0, total: 1 }`, `tests.result` `'pass'`.
    - `[none]`: `status` `DONE_WITH_CONCERNS`, `concerns` `[{ text: NO_COUNT_LINE, file: <none>, source: 'script' }]`, `tests.counts` null.
    - `[fail, none]`: `errors` `[\`$.testRuns: the last run that counted tests, ${red}, failed (exit 1, failing parses); a done reply needs a passing run\`]`.
    - `[zero, none]`: `errors` `[\`$.testRuns: the last run that counted tests, ${zero}, ran no test\`]`.
  - In `a file outside the task scope, and a run with no count line, make DONE_WITH_CONCERNS`, the expected concern becomes `{ text: NO_COUNT_LINE, file: fix, source: 'script' }` (import `NO_COUNT_LINE` from `../lib/suite.mjs`).
  - `verify.spec.mjs`: `implRun(root, name, out, status)` takes `out` as a string, null or an array of outputs. Each output is one `runCovering` run with `now` `2026-01-01T00:00:0<i>.000Z`, in order. The recorded `tests.runs` lists them all, and `tests.counts` is the counts of the last counted one.
  - New test `test-record reads the last run that printed a count line: a later run with none adds no warning, only uncounted runs do, and the record comparison reads the counted run`. The host record counts 4.
    - `implRun(root, 'T1 impl', ['# tests 4\n# pass 4\n', 'tsc: no errors\n'])`: `test-record` is `pass`.
    - Then `implRun(root, 'T2 impl', ['tsc: no errors\n', 'lint clean\n'])` and `implRun(root, 'T3 fix r1', ['# tests 17\n# pass 17\n', 'tsc: no errors\n'])`: the verdict is `warn`, and the summary ends with `2 test count warning(s)`. The output matches `/T2 impl: no covering run printed a count line, so what it ran is unconfirmed/` and `/T3 fix r1: the covering run \.superpowers\/sdd\/add-x\/tests\/T3-fix-r1-[^ ]+ counts 17 tests, more than the apply record \(4\)/`, and does not match `/T1 impl/`.
  - In `test-record warns on an impl or fix covering run with no count line, or one the record contradicts` (name kept), the T2 regex becomes `/T2 impl: no covering run printed a count line/`.
  - `reply-v1.spec.mjs`, `computedDiffers names a status that only the no-count-line concern changed`: `computedDiffers('impl', { status: 'DONE' }, { status: 'DONE_WITH_CONCERNS', concerns: [{ text: NO_COUNT_LINE, source: 'script' }] })` deep-equals `['status-computed (DONE -> DONE_WITH_CONCERNS, no-count-line)']`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/suite.spec.mjs plugins/adf/scripts/__tests__/reply.spec.mjs plugins/adf/scripts/__tests__/verify.spec.mjs scripts/parity/__tests__/reply-v1.spec.mjs`. Expected: the new and the changed tests fail.
- [ ] **Step 3: Implement** the Interfaces block. `reply-v1.mjs` imports `NO_COUNT_LINE` from the suite module it already imports and compares `c.text === NO_COUNT_LINE`. Then the text:
  - `reply.mjs` header: `tests` gives result from the last run by its stamp and counts from the last run that printed a count line (`lib/suite.mjs lastCounted`). A done reply needs a passing last run. Its last counted run must pass and count a test. No counted run is a script concern.
  - `implementer.md:23-25`: "a `done` reply whose last run failed, timed out or ran no test is refused." becomes "a `done` reply whose last run failed or timed out is refused, and so is one whose last run that printed a count line failed or counted no test. A run that prints no count line, such as a type check, may come after it."
  - `apply.md:253`: "a covering run with no count line" becomes "no covering run that printed a count line".
  - `verify.md:125-131`: a reply's count is its last covering run that printed a count line, and a later run that prints none, such as a type check, changes nothing. These are warnings: a done reply that names no covering run; a reply none of whose runs printed a count line; a counted run with more tests than the apply record. Keep the heading and `the counts come from the records, never from a reply's prose`.
  - `docs/guide/cycle/verify.md`, after line 40: `A reply's test count comes from its last covering run that printed a count line, so a type check after the tests adds no warning. The check warns when no run of a reply printed one, or when a run counts more tests than the record.`
  - Lessons `verify.md` row 99 and `apply.md` row 99: in the decision, "the last covering run" becomes "the last covering run that printed a count line (iteration 31: a type check after the tests prints none)", and "a run with no count line" becomes "a reply none of whose runs printed a count line". Add the evidence item `` `plugins/adf/scripts/__tests__/verify.spec.mjs`: `test-record reads the last run that printed a count line` `` to row 99 of `verify.md`, and `` `plugins/adf/scripts/__tests__/reply.spec.mjs`: `the count comes from the last run that printed a count line` `` to row 99 of `apply.md`.
  - `CHANGELOG.md`, `### Fixed`, below the Task 1 line: `- A reply's test count comes from its last covering run that printed a count line. A run with no count line after it, such as a type check, adds no implementer concern and no verify warning; a reply none of whose runs printed one still gets both. A done reply whose last counted run failed is refused.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/lib/suite.mjs plugins/adf/scripts/lib/reply.mjs plugins/adf/scripts/lib/verify.mjs plugins/adf/schema/prompts/implementer.md plugins/adf/schema/instructions/apply.md plugins/adf/schema/instructions/verify.md scripts/parity/lib/reply-v1.mjs docs/guide/cycle/verify.md docs/lessons/verify.md docs/lessons/apply.md CHANGELOG.md plugins/adf/scripts/__tests__/suite.spec.mjs plugins/adf/scripts/__tests__/reply.spec.mjs plugins/adf/scripts/__tests__/verify.spec.mjs scripts/parity/__tests__/reply-v1.spec.mjs && git commit -m "fix(adf): a reply's test count comes from its last run that printed a count line (#73)" && git push`.

### Task 3: A path nothing exercised fails unless a file records why no test can (#30)

**Files:**
- Modify: `plugins/adf/schema/verify-c4.schema.json:5,77-89`
- Modify: `plugins/adf/scripts/lib/verify-reply.mjs:7-17,133-136,164-211` (header, `c4Scope`, `c4Inputs`, c4 `check` and `compute`)
- Modify: `plugins/adf/scripts/dispatch.mjs:462-465` (Files in scope from `c4Scope`)
- Modify: `plugins/adf/scripts/lib/reply-render.mjs:118-134` (`c4Lines`)
- Modify: `plugins/adf/schema/instructions/verify.md:202-218`, `plugins/adf/schema/prompts/verify-c4.md`, `plugins/adf/schema/instructions/plan.md:28`
- Modify: `docs/guide/cycle/verify.md:1-6,44`, `docs/guide/cycle/propose.md:1-7,54`, `docs/lessons/verify.md:140`, `CHANGELOG.md` (`### Changed`)
- Test: `plugins/adf/scripts/__tests__/verify.spec.mjs:815-827,843-856,892-909` (and a new test), `plugins/adf/scripts/__tests__/replies.spec.mjs:43-55`, `plugins/adf/scripts/__tests__/reply-render.spec.mjs`

**Interfaces:**
- Produces:
  - Schema: each `exercised` item requires `untestable`: `{ "type": ["object", "null"], "additionalProperties": false, "required": ["reason", "where"], "properties": { "reason": non-empty string, "where": { file: non-empty string, line: integer ≥ 1, both required, no other key } } }`. The description says: `exercisedBy` null fails unless `untestable` cites the line of a file in scope that records why no test can; then it warns.
  - `c4Scope(root, change) -> string[]`: absolute paths `[<change>/design.md, <change>/specs, <change>/tasks.md, <change>/plan.md, <verify>/developer.txt when it exists]`. `c4Inputs` returns `{ case, proseEdits, removals, scope }`.
  - c4 `check`, per `exercised[i]` (Ruling 6 for paths):
    - `exercisedBy` and `untestable` both not null: `$.exercised[<i>].untestable: <path> was exercised, so it records no reason`.
    - `where.file` is not an existing file equal to a scope entry or under its `specs` entry: `$.exercised[<i>].untestable.where.file: <file> is not a file of the Files in scope`.
    - `where.line` past the file's last line (a final newline ends the last line): `$.exercised[<i>].untestable.where.line: <file> has <n> line(s), not <line>`.
  - c4 `compute`: `exercisedBy` null with `untestable` null goes to `fail` with Ruling 7's text; with a reason it goes to `warn` as today.
  - `c4Lines(...).exercised` entry: `<mechanism>, <path>: exercised by <x>` | `not exercised: <reason> (<file>:<line>) (warning)` | `not exercised, no recorded reason (failure)` (a missing `untestable` reads as null).

- [ ] **Step 1: Write the failing tests.**
  - `verify.spec.mjs`: `c4Ctx` adds `scope: c4Scope(root, CHANGE)`, computed at each call (import `c4Scope`).
  - In `c4: the script computes the verdict …`, the entries get `untestable: null`. The unexercised one gives `[verdict, fail]` `['fail', ['nothing exercised m: p, and no file records why no test can']]`.
  - New test `c4: a path nothing exercised fails, unless a file in scope records why no test can; a citation outside them or past the file's end is refused`. Use `host()`, then commit `adf/changes/add-x/specs/greeting/notes.md` with `'a\nb'` (no final newline). Let `entry(untestable, exercisedBy = null)` be `{ mechanism: 'm', path: 'p', exercisedBy, untestable }`.
    - Citing `adf/changes/add-x/plan.md` line 1: verdict `warn`, `warn` `['nothing exercised m: p']`, `fail` `[]`.
    - Citing `./adf/changes/add-x/tasks.md` line 1 is valid. So is `adf/changes/add-x/specs/greeting/notes.md` line 2. Line 3 of `notes.md` gives `['$.exercised[0].untestable.where.line: adf/changes/add-x/specs/greeting/notes.md has 2 line(s), not 3']`.
    - Citing `adf/changes/add-x/proposal.md` gives `['$.exercised[0].untestable.where.file: adf/changes/add-x/proposal.md is not a file of the Files in scope']`. `adf/changes/add-x/design.md`, absent, gives the same error for its path.
    - After `writeDeveloper(...)`, citing `.superpowers/sdd/add-x/verify/developer.txt` line 1 is valid.
    - `entry({ reason: 'r', where: { file: 'adf/changes/add-x/plan.md', line: 1 } }, 'x.spec')` gives `['$.exercised[0].untestable: p was exercised, so it records no reason']`.
  - `a developer section recorded after c4 …`: the first reply's entry gets `untestable: null`, and the verdict line is `'Verdict: FAIL'`. The second reply's entry gets `untestable: null`.
  - `assemble renders …`: the CLI entry gets `untestable: null`. The retry entry gets `untestable: { reason: 'needs a live board', where: { file: 'adf/changes/add-x/plan.md', line: 1 } }`. The exercised assertion becomes `/## Exercised and not exercised\n\n- greet, the CLI: exercised by a\.spec\n- greet, the retry: not exercised: needs a live board \(adf\/changes\/add-x\/plan\.md:1\) \(warning\)\n\n## /`. The c4 result regex stays.
  - `replies.spec.mjs`: the valid `verify-c4` entry gets `untestable: { reason: 'needs real hardware', where: { file: 'adf/changes/c/design.md', line: 4 } }`. The invalid reply gets `exercised: [{ mechanism: 'm', path: 'p', exercisedBy: null }]`, and the expected list gains `'$.exercised[0]: untestable is required'`.
  - `reply-render.spec.mjs`, `c4Lines renders what exercised a path, a recorded reason, or no reason as a failure`: three entries give `['m, a: exercised by a.spec', 'm, b: not exercised: needs a board (adf/changes/c/plan.md:3) (warning)', 'm, c: not exercised, no recorded reason (failure)']`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/verify.spec.mjs plugins/adf/scripts/__tests__/replies.spec.mjs plugins/adf/scripts/__tests__/reply-render.spec.mjs plugins/adf/scripts/__tests__/dispatch.spec.mjs`. Expected: the new and the changed tests fail; `dispatch.spec.mjs` passes.
- [ ] **Step 3: Implement** the Interfaces block. `scripts/dispatch.mjs` pushes `['Files in scope', c4Scope(root, change)]` where it builds the list today. In the header of `verify-reply.mjs`, the c4 `fail:` line gains "a path of a new mechanism nothing exercised whose reply cites no line that records why no test can". The `warn:` line keeps such a path with that line cited. Add the `untestable` citation rule. Then the text:
  - `verify.md`, the `New mechanisms` bullet, and the same text in the verbatim block of `verify-c4.md`. Append: `A path nothing exercised fails, unless a line of the change's files records why no test can cover it; with that line it is a warning.`
  - `verify.md:205-218`, the verdict paragraph. It fails on a path nothing exercised with no recorded reason (`exercisedBy: null`, `untestable: null`). It warns on such a path with the line cited. `untestable` cites a line of a file of the prompt's Files in scope, by its path relative to `<root>`. A reason on an exercised path, or a citation outside those files or past the file's end, is a refused reply. The rendering sentence lists the three forms of Ruling 7.
  - Then a paragraph with the remedies: an apply round whose task adds the test (`plan.mjs reopen`); a check run with the developer (`verify.mjs developer`), which makes `verify c4` run again; the developer's reason written in `design.md`, then `verify c4` again; or a ruling on `c4`.
  - `verify-c4.md`, after the verbatim block: `exercised` gives `untestable`, null for a path something exercised. For a path nothing exercised, it gives the reason no test can cover it and the `where` of the line that records it (a file of the Files in scope, by its path relative to `<root>`, and a line number). It gives null when no file records one. "By reading" is no reason.
  - `plan.md`, a paragraph after line 28: `**A path checked by reading says why no test can.** A step that checks a path of a mechanism by reading, with no test, states on its own line why no test can cover it, such as real hardware or a live environment. "By reading" alone is no reason. No gate checks it: \`verify c4\` fails a path that nothing exercised unless a line of the change's files records why no test can, and this line is that record.`
  - `docs/guide/cycle/verify.md`: add `plugins/adf/scripts/lib/verify-reply.mjs` to `sources:`. The `verify c4` bullet gains: `It fails a path that nothing exercised, unless a line of the change's files says why no test can cover it; then it warns.`
  - `docs/guide/cycle/propose.md`: add `plugins/adf/schema/instructions/plan.md` to `sources:`. After the gates paragraph (line 54), add: `A step of \`plan.md\` that checks a path by reading, with no test, says on its line why no test can cover it, such as real hardware or a live environment. \`/adf:verify\` fails a path of a new mechanism that nothing exercised, unless a line of the change's files gives that reason.`
  - Lessons row 140: append to the decision `; since iteration 31 a path nothing exercised fails \`c4\`, unless a line of the change's files records why no test can, and then it warns (#30)`. Add the evidence items `` `plugins/adf/schema/instructions/verify.md`: `A path nothing exercised fails, unless a line of the change's files records why no test can cover it` `` and `` `plugins/adf/scripts/__tests__/verify.spec.mjs`: `c4: a path nothing exercised fails, unless a file in scope records why no test can` ``.
  - `CHANGELOG.md`, `### Changed`, first line, above the `adf-jira` lines: `- \`verify c4\` fails a path of a new mechanism that nothing exercised, unless the reply cites a line of the change's files that records why no test can cover it; with that line it warns. The plan instruction asks a step checked by reading to state that reason on its line.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/schema/verify-c4.schema.json plugins/adf/scripts/lib/verify-reply.mjs plugins/adf/scripts/dispatch.mjs plugins/adf/scripts/lib/reply-render.mjs plugins/adf/schema/instructions/verify.md plugins/adf/schema/prompts/verify-c4.md plugins/adf/schema/instructions/plan.md docs/guide/cycle/verify.md docs/guide/cycle/propose.md docs/lessons/verify.md CHANGELOG.md plugins/adf/scripts/__tests__/verify.spec.mjs plugins/adf/scripts/__tests__/replies.spec.mjs plugins/adf/scripts/__tests__/reply-render.spec.mjs && git commit -m "fix(adf): verify c4 fails a path nothing exercised unless a file records why no test can (#30)" && git push`.

### Task 4: `skill-edit` runs the suite on a stale record

**Files:**
- Modify: `plugins/adf/scripts/verify.mjs:33-40,113-126,149-157` (header, `afterEdit`, the `skill-edit` case)
- Modify: `plugins/adf/schema/instructions/verify.md:252-257`
- Modify: `docs/guide/cycle/verify.md:70`, `docs/lessons/verify.md:105`, `CHANGELOG.md` (`### Fixed`)
- Test: `plugins/adf/scripts/__tests__/verify.spec.mjs` (after the test at 742-761)

**Interfaces:**
- Produces: `afterEdit(root, change, edit) -> { ...edit, run: withSuite(root, change, edit.run) }` in `scripts/verify.mjs` (Ruling 13). `verify.mjs skill-edit` returns it.

- [ ] **Step 1: Write the failing test** `skill-edit runs the suite on a stale record, as run --suite does`. Set up with `host({ record: false, outsidePlan: ['adf/settings.json'] })`, then `writeCommand(root, <the passing node -e command of the run --suite test>)` and a commit `planning`. Then commit the record naming HEAD. Write `.claude/skills/s/SKILL.md`, then `out = verifyCli(['skill-edit', '--change', CHANGE, '--root', root, '--message', 'docs(skills): s'], { env: {} })`. Assert:
  - `byId(out.run)['test-record'].verdict` is `'fail'` (the edit made the record stale);
  - `out.run.suite.status` is `'pass'` and `out.run.ok` is true;
  - `existsSync(join(verifyDir(root, CHANGE), 'test-record.json'))` is true;
  - `out.ok` is true and `out.record` is `'skill-edit-1'`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/verify.spec.mjs`. Expected: the new test fails (`out.run.suite` is undefined).
- [ ] **Step 3: Implement** the Interfaces block. The usage comment of `skill-edit` ends: "run again, and on a stale test record the suite, as run --suite does". In `verify.md:254-257`, the sentence becomes: "Then it commits, records the sha in the ledger, where every later run reads it, and runs the checks again, and the whole suite when the edit made the record stale, as `verify.mjs run --suite` does: wait for it by the same rule." Keep `No plan task is back-filled for it.`. Then:
  - `docs/guide/cycle/verify.md`: the `.claude/skills/` row reads `An approved skill edit, in a commit of its own. The checks run again, and the suite when the edit made the test record stale.`
  - Lessons row 105: append to the decision `; since iteration 31 \`skill-edit\` runs the whole suite when the edit makes the test record stale`.
  - `CHANGELOG.md`, `### Fixed`, below the Task 2 line: `- \`verify.mjs skill-edit\` runs the whole suite when the skill edit makes the apply test record stale, as \`verify.mjs run --suite\` does. Before, an approved skill edit left a failing \`test-record\`.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/scripts/verify.mjs plugins/adf/schema/instructions/verify.md docs/guide/cycle/verify.md docs/lessons/verify.md CHANGELOG.md plugins/adf/scripts/__tests__/verify.spec.mjs && git commit -m "fix(adf): verify.mjs skill-edit runs the suite on a stale test record" && git push`.

### Task 5: Verify applies the doc edits of `verify c4` before the record (#50, #73, part 3)

**Files:**
- Modify: `plugins/adf/schema/verify-c4.schema.json:5,14-46` (`patch` on a finding)
- Modify: `plugins/adf/scripts/lib/verify-reply.mjs` (header; c4 `check` and `compute`; `summaryOf`; `recordVerifyReply`; import `C4_DIFF`)
- Modify: `plugins/adf/scripts/lib/ledger.mjs:189-225` (`SCRIPTED['doc-edit']`, `docEditsOf`)
- Modify: `plugins/adf/scripts/lib/review-state.mjs:602-609` (`onlyOutsideReview` takes `keep`)
- Modify: `plugins/adf/scripts/lib/verify.mjs` (`C4_DIFF`; `checkOutOfPlan`; `runChecks`; `computeVerdict`; `resolutionCommands`; `renderReport`; `docEdit`; `assemble`)
- Modify: `plugins/adf/scripts/verify.mjs` (header, `USAGE`, `TAKES`, the `doc-edit` case), `plugins/adf/scripts/dispatch.mjs:96-98` (comment)
- Modify: `plugins/adf/schema/instructions/verify.md` (the drift bullet, the reply-record paragraph 173-176, a doc-edit paragraph after the c4 paragraph, the verdict paragraph 303-310), `plugins/adf/schema/prompts/verify-c4.md`, `plugins/adf/schema/templates/verify.md:48-54`, `plugins/adf/skills/verify/SKILL.md:48-50,56-58`
- Modify: `docs/guide/cycle/verify.md`, `docs/lessons/verify.md:77`, `CHANGELOG.md` (`### Added`)
- Test: `plugins/adf/scripts/__tests__/verify.spec.mjs` (new tests), `plugins/adf/scripts/__tests__/ledger.spec.mjs`, `plugins/adf/scripts/__tests__/replies.spec.mjs:43-55`

**Interfaces:**
- Consumes: Task 3's `c4Scope` and `c4Ctx`; Task 4's `afterEdit`.
- Produces:
  - Schema: a finding takes an optional `patch: { "type": "string", "pattern": "^diff --git " }`.
  - c4 `check`, per finding `i` that carries `patch` (a final newline added when missing, as for c8; paths per Ruling 6):
    - kind not `doc-drift`: `$.findings[<i>].patch: only a doc-drift finding carries a patch`;
    - `patchPaths` throws: `$.findings[<i>].patch: git apply cannot read it: <reason>`;
    - a path not in its `where`: `$.findings[<i>].patch: it edits <p>, a file the finding's where does not name`;
    - a path under `adf/` (`ROOT` of `layout.mjs`) or `.claude/skills/`, other than `changePath(change, 'design.md')`: `$.findings[<i>].patch: it edits <p>, under adf/ or .claude/skills/; of those only the change's design.md takes a doc edit`;
    - `applyCheck` refuses it: `$.findings[<i>].patch: git apply --check refuses it in <root>: <reason>`;
    - with no error so far and two patches or more, the joined patch refused: `$.findings: the doc-drift patches do not apply together (git apply --check: <reason>); give the edits of one file as one patch`.
  - c4 `compute`: a `doc-drift` with `patch` goes to `fix` (`doc-drift at <where>`), not to `warn`; the verdict reads `fail` and `warn` only; the result is `{ check, verdict, summary, fail, warn, fix, proseEdits }`; `summaryOf(fail, warn, text, fix = [])` adds `doc edits: <fix joined by '; '>` (Ruling 8).
  - `C4_DIFF = 'c4.diff'` in `lib/verify.mjs`. `recordVerifyReply` writes `<verify>/c4.diff` from the patches of an accepted c4 reply in finding order, or removes it when none; `result.diff` is its path relative to `<root>`, or null.
  - `SCRIPTED['doc-edit'] = ['sha', 'reply', 'files']`; `docEditsOf(records) -> Array<{ sha, reply, files: string[] }>`.
  - `onlyOutsideReview(root, change, from, { keep = [] } = {})` (Ruling 12).
  - `docEdit(root, { change, message, tracks = 'tasks.md', env = process.env, now }) -> { ok: true, commit, files, record, diff, run }`. It refuses, writing nothing, in this order:
    - no change: as `skillEdit`;
    - a message that is no Conventional Commit: as `skillEdit`;
    - no `<verify>/c4.json` or no item in its `result.fix`: `the c4 section lists no doc edit to apply`;
    - no `c4.diff`: `no .superpowers/sdd/<change>/verify/c4.diff: record the verify c4 reply with dispatch.mjs reply, which writes it`;
    - a dirty tree (`changedPaths`): `the tree already holds changes (<paths>); commit or remove them before applying the doc edits`;
    - `applyCheck` refuses the diff: `the doc edits no longer apply, and nothing was changed: <reason>`.

    Then it runs `gitApply`, `commitPaths(root, { only: patchPaths(...), message })`, `appendScripted(root, change, 'doc-edit', { sha, reply: <section.reply>, files: <files joined by ','> })` and `runChecks`, in that order.
  - `runChecks`: the `doc-edit` shas go to `onlyOutsideReview` as `keep`. `checkOutOfPlan(root, change, git, base, skillEdits, knowledge, docEdits = [])` skips a file that the `doc-edit` record of the file's commit lists. Its first output line ends with `; doc-edit commits: <n>`.
  - `computeVerdict`, for an accepted c4 section with `result.fix` items:
    - when no `doc-edit` record names its `reply` and no decline counts (Ruling 10): the refusal `c4 has <n> doc edit(s) to apply: run verify.mjs doc-edit, or record the developer's decline as a ruling on doc-edit`, and `docEdit: true` among the ids;
    - when the decline counts and no record names the reply: the c4 check of Ruling 10;
    - when a `doc-edit` record names the reply: no refusal, and the check is unchanged.
  - `resolutionCommands(root, change, { redispatch, needsRuling, rerun, docEdit = false })` also returns:
    - `docEditCommand`: `${script('verify.mjs')} doc-edit --message "<type(scope): description>" --change <change> --root "<root>"`;
    - `declineCommand`: `${script('ledger.mjs')} ruling --check doc-edit --reason "<the developer's reason, in their words>" --change <change> --root "<root>"`;
    - both null when `docEdit` is false.
  - `renderReport` refusal: after `Needs a ruling:`, when `docEditCommand` is set, the lines `Doc edits to apply: <docEditCommand>` and `Or, on the developer's decline: <declineCommand>`.
  - `assemble`, c4 renderer, after `Removal accounting`, one of:
    - `labelled('Doc edits', ['\`<sha>\`: <files joined by ', '>', …])`, from the records naming the section's reply;
    - `**Doc edits:** declined by the developer: <reason> (<ruling id>)`;
    - `**Doc edits:** none`.
  - CLI: `verify.mjs doc-edit --change <name> --message <message> [--root <dir>]` returns `afterEdit(root, change, docEdit(...))`.

- [ ] **Step 1: Write the failing tests.** In `verify.spec.mjs`, a local `docHost()`:
  - `host({ record: false, outsidePlan: ['adf/settings.json'] })`, the passing `writeCommand` and a commit `planning`;
  - then commit `lib/a.mjs` `'// greets once\nexport const a = 1\n'` (the plan's `lib/` covers it), then the record naming HEAD;
  - make `patch`: write `// greets twice`, take `git diff -- lib/a.mjs` plus `\n`, then `git checkout -- lib/a.mjs`;
  - return `{ root, patch, drift }`, with `drift = { kind: 'doc-drift', where: [{ file: 'lib/a.mjs', line: 1 }, { file: changeFile('specs/greeting/spec.md'), line: 2 }], text: 'the comment says once', patch }`.

  The tests:
  - `c4: a doc-drift patch edits only files of its finding, outside adf/ and .claude/skills/ but for the change's design.md, and applies alone and joined`. After `docHost()`, commit `adf/changes/add-x/design.md` and `adf/changes/other/design.md`, then take one patch of each the same way; each finding that carries one names its file in `where`, beside a second side. With `c4Ctx(root)`:
    - `{ ...CONTRADICTION, patch }` gives `['$.findings[0].patch: only a doc-drift finding carries a patch']`;
    - `drift` with `where` naming two other files gives `['$.findings[0].patch: it edits lib/a.mjs, a file the finding's where does not name']`;
    - the patch of `adf/changes/other/design.md`, its `where` naming it, is refused, matching `/it edits adf\/changes\/other\/design\.md, under adf\/ or \.claude\/skills\//`;
    - the patch of `adf/changes/add-x/design.md` is valid, and so is `drift` with `where[0].file` `'./lib/a.mjs'`;
    - `patch.replace('once', 'thrice')` matches `/^\$\.findings\[0\]\.patch: git apply --check refuses it in /`;
    - two findings that each carry `patch` match `/the doc-drift patches do not apply together/`;
    - `drift` alone gives `[verdict, fix, warn]` `['pass', ['doc-drift at lib/a.mjs:1, adf/changes/add-x/specs/greeting/spec.md:2'], []]`, and the summary starts with `doc edits: doc-drift at lib/a.mjs:1`;
    - `DRIFT` with no patch still warns.
  - `c4: an accepted reply joins its doc patches into c4.diff, and a reply with none removes it`. After `docHost()` and `runChecks`, `judge(root, CHANGE, 'c4', c4Reply({ findings: [drift] }))`. `result.diff` is `.superpowers/sdd/add-x/verify/c4.diff`, and the file holds `patch`. A second `judge` with `c4Reply()` leaves no `c4.diff`.
  - `verdict: a waiting doc edit refuses until doc-edit commits it or the developer declines it`. After `docHost()`, run `runChecks`, `judge` c8, then `judge` c4 with `drift`.
    - `computeVerdict`: `ok` false. `refusals` is `["c4 has 1 doc edit(s) to apply: run verify.mjs doc-edit, or record the developer's decline as a ruling on doc-edit"]`. `docEditCommand` and `declineCommand` are the exact strings of the Interfaces block. `renderReport(result, { change: CHANGE })` matches `/Doc edits to apply: node "[^"]+verify\.mjs" doc-edit/`.
    - Then `appendRecord(root, CHANGE, 'ruling', { check: 'doc-edit', reason: "the spec is the side to fix" }, { env: {} })`. The line is `'Verdict: PASS WITH WARNINGS'`. The c4 check has `verdict` `'warn'` and `display` `'WARN'`, and its `summary` ends with `"; doc edits declined by the developer: the spec is the side to fix"`. The record that `assemble(root, { change: CHANGE })` writes holds `**Doc edits:** declined by the developer: the spec is the side to fix (ruling-1)`.
    - Then `judge` c4 with `drift` again, at `now` one second after the ruling: the refusal is back.
  - `doc-edit commits the c4 patches alone, records them, keeps the session and runs the suite on a stale record`. After `docHost()`, run `runChecks(root, { change: CHANGE, env: {} })`, then `judge` c8, then `judge` c4 with `drift`.
    - A stray file makes `verifyCli(['doc-edit', …, '--message', 'docs(adf): say twice'], { env: {} })` throw `/the tree already holds changes \(stray\.txt\)/`. Remove the stray.
    - Then `out = verifyCli(...)`:
      - `out.files` is `['lib/a.mjs']`, the file says `twice`, and the last subject is `docs(adf): say twice`;
      - `out.record` is `'doc-edit-1'`; the ledger's record has `sha` `out.commit`, `reply` `.superpowers/sdd/add-x/replies/verify-c4.json` and `files` `lib/a.mjs`;
      - `out.run.cleared` is null and `c4.json` still exists;
      - `byId(out.run)['test-record'].verdict` is `'fail'`, `out.run.suite.status` is `'pass'` and `out.run.ok` is true.
    - A second `doc-edit` throws `/the doc edits no longer apply, and nothing was changed/`, and the ledger holds one `doc-edit` record.
    - `computeVerdict(...).line` is `'Verdict: PASS'`. `assemble(root, { change: CHANGE, commit: true })` commits a record that matches `` new RegExp(`\\*\\*Doc edits:\\*\\*\\n\\n- \`${out.commit}\`: lib/a\\.mjs`) ``; the commit keeps the tree clean.
    - Then `writeDeveloper(...)`: a `doc-edit` throws `/the c4 section lists no doc edit to apply/`, although `c4.diff` is still on disk.
  - `out-of-plan exempts the files of a recorded doc-edit commit, and only those`. In `host()`, `sha = commit(root, { 'docs/a.txt': 'a\n', 'src/z.mjs': 'z\n' })`; `out-of-plan` fails naming both. Then `appendScripted(root, CHANGE, 'doc-edit', { sha, reply: 'r.json', files: 'docs/a.txt' }, { env: {} })`. `out-of-plan` fails with the summary `1 file(s) outside every task: src/z.mjs`.
  - `ledger.spec.mjs`, `a doc-edit record carries the commit, the c4 reply and its files, and lists back for verify`. `appendScripted(root, 'c', 'doc-edit', { sha: 'abc1234', reply: 'r.json', files: 'docs/a.md,lib/b.mjs' }, { env: {}, now })` gives `{ id: 'doc-edit-1', kind: 'doc-edit', at: now, sha: 'abc1234', reply: 'r.json', files: 'docs/a.md,lib/b.mjs' }`. `docEditsOf(listRecords(root, 'c'))` gives `[{ sha: 'abc1234', reply: 'r.json', files: ['docs/a.md', 'lib/b.mjs'] }]`. A record with no `files` throws `/doc-edit needs files/`.
  - `replies.spec.mjs`: the valid `verify-c4` finding gets a `patch` (`diff --git a/docs/a.md b/docs/a.md\n…`); the invalid reply's finding gets `patch: '--- a/x\n'`, and the expected list gains `'$.findings[0].patch: "--- a/x\n" does not match ^diff --git '`.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf/scripts/__tests__/verify.spec.mjs plugins/adf/scripts/__tests__/ledger.spec.mjs plugins/adf/scripts/__tests__/replies.spec.mjs plugins/adf/scripts/__tests__/review-state.spec.mjs`. Expected: the new tests fail; `review-state.spec.mjs` passes.
- [ ] **Step 3: Implement** the Interfaces block. Comments:
  - the header of `verify-reply.mjs` gains the patch checks, the `fix` list and `c4.diff`;
  - the comment of `SCRIPTED` gains the row `doc-edit  sha, reply, files  \`verify.mjs doc-edit\`: the commit of the c4 patches, the c4 reply they answer and the committed paths`;
  - the comments of `runChecks` and `checkOutOfPlan` say what a doc-edit commit keeps and exempts;
  - the usage comment of `scripts/verify.mjs` gains the `doc-edit` entry: what it applies, commits and records, its three refusals, the run and the suite;
  - the `reply` comment of `scripts/dispatch.mjs:96-98` names `verify/c4.diff` beside `verify/c8.diff`.

  Then the text:
  - `verify.md`, the drift bullet, and the same text in the verbatim block of `verify-c4.md`. Append after the cited sentence: `A drift whose stale side the agent can fix carries that fix as a patch, which verify applies before the record.`
  - `verify.md:173-176`: "for `verify c8` it also joins …" gains "and for `verify c4` the doc-drift patches into `<verify>c4.diff`".
  - After the c4 verdict paragraph, a new paragraph headed `**A doc drift that \`verify c4\` can fix is fixed by script, before the record.**`:
    - the patch: a unified diff that `git apply` accepts in `<root>`, its paths files the finding's `where` names;
    - the refusals: a patch on another kind; a file its `where` does not name; a file under `adf/` or `.claude/skills/` other than the change's `design.md`; a failed `git apply --check`, alone or joined;
    - the sentence `A drift with a patch is a doc edit, not a warning.`;
    - the `doc-edit` command in a bash block, with no approval asked, since the review reads the commit;
    - its three refusals, what it applies, commits and records, the run again and the suite on a stale record ("wait for it as for `verify.mjs run --suite`");
    - the kept session, the `out-of-plan` exemption, and no "Added during apply" line;
    - the verdict refuses while a doc edit waits; a decline is the developer's ruling on `doc-edit`, and `c4` then shows it and counts as a warning.
  - `verify.md:303-310`: the refusal also names `docEditCommand` and `declineCommand` when a doc edit waits.
  - `verify-c4.md`, after the verbatim block: a `doc-drift` finding carries `patch` only when you can write the fix of its stale side. Use the c8 patch form: `diff --git a/<path> b/<path>` headers with paths relative to `<root>`, each a file the finding's `where` names the same way; context lines copied exactly; nothing after the last hunk; the edits of one file in one patch. No patch edits a file under `adf/` or `.claude/skills/`, except the change's own `design.md`. A drift you cannot fix that way carries none.
  - Template, c4 section after `**Removal accounting:**`: `**Doc edits:** <!-- the commit of each doc edit verify.mjs doc-edit applied, with its files; the developer's decline; or none -->`.
  - `SKILL.md` step 5 becomes `**Apply the doc edits, then resolve stale skills.**`:
    - when the recorded `verify c4` result lists `fix` items, run `verify.mjs doc-edit --message "<type(scope): description>"`; it commits them and runs the checks again, and the suite when the record went stale: wait for it as in step 3;
    - ask nothing, since the review reads the commit; a decline is the developer's, recorded as a ruling on `doc-edit`;
    - then the stale skills as today.

    Step 7 also names `docEditCommand`.
  - `docs/guide/cycle/verify.md`:
    - a step `3. Apply the doc edits of \`verify c4\` with \`verify.mjs doc-edit\`.`, the later steps renumbered;
    - the `verify c4` bullet gains `A doc drift it can fix comes with a patch, and the command applies it.`;
    - under `## What it asks`: `Nothing for a doc edit: the review reads its commit. To decline the edits, give a reason; the command records it as a ruling on \`doc-edit\`.`;
    - a row `| The files of a doc edit | A doc edit of \`verify c4\`, in a commit of its own. |`;
    - under `## How it resumes`: `A doc-edit commit keeps the sections too.`
  - Lessons row 77: the decision becomes `ported. changed — since iteration 31 a drift whose stale side the c4 agent can fix carries a patch, and \`verify.mjs doc-edit\` applies and commits it before the record, with no approval; a drift with no patch stays a warning (#50, #73).` Add the evidence items `` `plugins/adf/schema/instructions/verify.md`: `A drift with a patch is a doc edit, not a warning.` `` and `` `plugins/adf/scripts/__tests__/verify.spec.mjs`: `doc-edit commits the c4 patches alone` ``.
  - `CHANGELOG.md`, `### Added`, first line, above the `adf-jira` lines: `- \`verify.mjs doc-edit\`: a doc drift whose stale side the \`verify c4\` agent can fix carries a patch. The script checks it, and \`doc-edit\` applies and commits it before the record, with no approval, then runs the checks again and the suite on a stale record. The verdict waits for it; a decline is the developer's ruling on \`doc-edit\`. A drift with no patch stays a warning.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf/schema/verify-c4.schema.json plugins/adf/scripts/lib/verify-reply.mjs plugins/adf/scripts/lib/ledger.mjs plugins/adf/scripts/lib/review-state.mjs plugins/adf/scripts/lib/verify.mjs plugins/adf/scripts/verify.mjs plugins/adf/scripts/dispatch.mjs plugins/adf/schema/instructions/verify.md plugins/adf/schema/prompts/verify-c4.md plugins/adf/schema/templates/verify.md plugins/adf/skills/verify/SKILL.md docs/guide/cycle/verify.md docs/lessons/verify.md CHANGELOG.md plugins/adf/scripts/__tests__/verify.spec.mjs plugins/adf/scripts/__tests__/ledger.spec.mjs plugins/adf/scripts/__tests__/replies.spec.mjs && git commit -m "feat(adf): verify applies the doc edits of verify c4 by script before the record (#50, #73)" && git push`.

### Task 6: The English check recognises `verify.mjs doc-edit`

**Files:**
- Modify: `plugins/adf-english-check/scripts/lib/english.mjs:245-252,312-324,403` (the `verify.mjs` entry, `coreCommit`, add `diffTargets`)
- Modify: `plugins/adf-english-check/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json:29`; generated: `plugins/adf-english-check/.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json`
- Modify: `docs/guide/plugins/adf-english-check.md:87`, `CHANGELOG.md` (`### Added`)
- Test: `plugins/adf-english-check/scripts/__tests__/hook.spec.mjs` (after the test at 354-369)

**Interfaces:**
- Produces:
  - `diffTargets(text: string) -> string[]`: the unique, normalised paths of the `+++ b/<path>` lines of a unified diff; `/dev/null` is skipped.
  - The `verify.mjs` entry, for `doc-edit --change <name>`: `root = resolve(dir, --root ?? '.')` and `diffFile = join(root, '.superpowers', 'sdd', <name>, 'verify', 'c4.diff')`. It returns `{ root, paths: diffTargets(<its text>), diffFile }`, or null when the file cannot be read.
  - `coreCommit` takes `found.diffFile` when the entry gives one; the `skill-edit --diff-file` rule stays.

- [ ] **Step 1: Write the failing test** `verify.mjs doc-edit checks the files of c4.diff and the lines it adds`. Use `repo()` and write `adf/changes/x/design.md` `'one\ntwo\nthree\n'`. `diff(added)` is `['diff --git a/adf/changes/x/design.md b/adf/changes/x/design.md', '--- a/adf/changes/x/design.md', '+++ b/adf/changes/x/design.md', '@@ -1,3 +1,4 @@', ' one', ' two', `+${added}`, ' three', ''].join('\n')`. `cmd` is `node /p/scripts/verify.mjs doc-edit --change x --message 'docs(adf): x' --root ${r.root}`.
  - With no `c4.diff`, `hook(cmd, '/').code` is 0.
  - With `.superpowers/sdd/x/verify/c4.diff` holding `diff(RU)`, the code is 2 and `stderr` matches `/adf\/changes\/x\/design\.md:3: /`.
  - With `diff('plain English')`, the code is 0.
- [ ] **Step 2: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node --import ./test/env.mjs --test plugins/adf-english-check/scripts/__tests__/hook.spec.mjs`. Expected: the new test fails at the code 2 assertion.
- [ ] **Step 3: Implement** the Interfaces block. The comment above the `verify.mjs` entry gains: "verify.mjs doc-edit: the files verify/c4.diff changes; the lines it adds are checked from the diff, since it applies them after this hook runs". The comment above the `diffFile` line of `coreCommit` names both commands. Then:
  - Set `"version": "0.9.0"` in `plugins/adf-english-check/.claude-plugin/plugin.json` and in the plugin's entry of `.claude-plugin/marketplace.json`. Run `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" node scripts/manifests.mjs`.
  - `docs/guide/plugins/adf-english-check.md`, a row below the `skill-edit` row: `| \`verify.mjs doc-edit --change <name> ...\` | always | the files that \`.superpowers/sdd/<name>/verify/c4.diff\` changes, and the lines the diff adds, which are not in the files yet |`.
  - `CHANGELOG.md`, `### Added`, below the Task 5 line: `- \`adf-english-check\` 0.9.0: the hook checks \`verify.mjs doc-edit\`: the files \`c4.diff\` changes and the lines it adds.`
- [ ] **Step 4: Run** the command of Step 2. Expected: pass.
- [ ] **Step 5: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add plugins/adf-english-check/scripts/lib/english.mjs plugins/adf-english-check/scripts/__tests__/hook.spec.mjs plugins/adf-english-check/.claude-plugin/plugin.json plugins/adf-english-check/.codex-plugin/plugin.json .claude-plugin/marketplace.json .agents/plugins/marketplace.json docs/guide/plugins/adf-english-check.md CHANGELOG.md && git commit -m "feat(adf-english-check): check the files and lines of verify.mjs doc-edit (0.9.0)" && git push`.

### Task 7: The result of the iteration

**Files:**
- Modify: `docs/iterations/31-verify-signal.md` (a `## Result` section at the end), `docs/roadmap.md:74` (row 31)

- [ ] **Step 1: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test`. Expected: all pass with the 5 expected skips; `check-lessons`, `check-release` and `check-guide` are ok.
- [ ] **Step 2: Check the diff for host data:** `git diff main -- plugins docs/guide CHANGELOG.md scripts | grep -n -E '^\+.*(/Users/|/home/|[A-Z][A-Z0-9]+-[0-9]+)'`. Expected: no host path, and no tracker key except generic ones and names such as `UTF-8`. Read the diff for usage project names. Expected: none.
- [ ] **Step 3: Write `## Result`:**
  - "Built on the branch `fix/31-verify-signal`. Nothing is released."
  - `### What each defect became`: one bullet each for #73 (its three parts), #30 and #50, and one for the skill-edit suite, each with its commits (`git log --oneline main..HEAD`).
  - `### Decided during the build`: the plan's rulings in one line each, then any ruling made during the build.
  - In `docs/roadmap.md`, row 31 ends with `(\`docs/iterations/31-verify-signal.md\`)`, as row 29 does.
- [ ] **Step 4: Commit and push:** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add docs/iterations/31-verify-signal.md docs/roadmap.md && git commit -m "docs(iterations): the result of iteration 31" && git push`.
- [ ] **Step 5: Whole-branch review** by a fresh reviewer against the design and this plan. Fix what it confirms, each fix its own commit with the test gate.
- [ ] **Step 6: Open the pull request** into `main` with `gh pr create`. Title: `fix(adf): verify signal (#73, #50, #30)`. The body lists the fixes by issue number, the new `verify.mjs doc-edit`, `adf-english-check` 0.9.0, and the accepted costs of the design (a doc edit outside the change directory runs the suite again; `deltas` can become a removal candidate of the retrospective). It has no tool credit.
