# Changelog

This file lists the changes of each release of ADF.
The form is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
A version is the package version in `.claude-plugin/marketplace.json`, and its tag is `v<version>`.
It lists the changes to the flow and its plugins. A change to the documentation alone is not listed and is not a release.

## [0.25.0] — 2026-12-25

### Upgrade from 0.24.0

Run `/adf:update`. No host file, settings key or `.gitignore` line changes. A quick change in flight goes on as it is: a `quick.md` with no `**Behaviour:**` line reads as `unchanged`. A new one must hold the line. If your CLAUDE.md says that `/adf:quick` changes no behaviour, correct it by hand: the update never edits that file.

### Added

- `/adf:quick` can make a small behaviour change and update the specs. `quick.md` states `**Behaviour:** unchanged` or `changed`. With `changed`, the new gate `quick-behaviour` needs a delta spec and the developer's yes, which `ledger.mjs ruling --check quick-behaviour` records. Archive merges the delta spec into `adf/specs/`.
- A quick task that changes no behaviour can write a delta spec too, to add a missing scenario or requirement. With no delta spec, it works as before.
- The new gate `quick-specs` limits the delta spec: at most three requirements, in capabilities that exist, none removed or renamed. With the behaviour unchanged, a `MODIFIED` requirement only gains scenarios. Archive's `check` step runs both gates again and refuses a delta spec that changed after the review.
- `affectedTestsCommand` takes a map of directories to commands, for a project whose packages each run their own tests: `{"apps/client": "npx vitest related --run {files}", "packages/*": "..."}`. `quick.mjs tests` runs each command in its directory, and names the changed files that no entry takes and the dependent packages it did not test. One command works as before. Closes #25.
- Machine-local settings: `.adf/settings.local.json` in the main checkout overrides `wholeSuiteCommand`, `affectedTestsCommand`, `failedTestsCommand`, `checks` and `levelModels` for one machine. `settings.mjs set --local` and `unset --local` write it; git ignores it. Closes #86.
- `adf-jira` 0.8.0: `/adf-jira:setup` shows the category of each status and checks the routes between the chosen statuses for each issue type, with the new `routes.mjs`. It names each route that no sampled issue proves. Run `/adf-jira:setup` again to record the categories. Part of #15.
- The preflight of propose, quick and apply warns when Superpowers is newer than the checked major release 6. The install takes the newest one, and Claude Code cannot pin it.

### Changed

- The quick estimate no longer sends every behaviour change to `/adf:propose`: a small one can have the fit `quick`.

### Fixed

- `/adf:quick` in a project without `/adf:init` wrote `.superpowers/` before it refused. `scope.mjs gather` now refuses first and writes nothing.

## [0.24.0] — 2026-12-22

### Upgrade from 0.23.0

Run `/adf:update`. It adds the `.gitignore` line `adf/changes/**/deps/logs/`. A project that does not
run `/adf:deps-audit` needs nothing else.

- To run `/adf:deps-audit`, put `osv-scanner` version 2 on your PATH. `deps.mjs check` gives the
  install command when it is missing. The audit asks for the package manager, the build command and
  the debt root on its first run, and records each answer in the change's branch.
- `adf-english-check` 0.9.1 knows the commits of `deps.mjs`.

### Added

- `/adf:deps-audit`: finds the known vulnerabilities in the dependencies of a web project, fixes what scripts can fix, and asks the developer about the rest. A change of the new schema `deps`. Every gate finding that the last scan holds needs a ruling. A ruled major or override update that needs code edits is staged, edited and then built and tested as one commit. The commands that install or update refuse the main checkout. An update is good only when the lock file shows it: the vulnerable version is gone and the new one is the target or newer. A transitive finding tries a bump of its root dependency within its major before an override, and an override pins the vulnerable copy only, by the key that moves the lock of each package manager. A bump keeps the declared range style and installs the planned target. The rulings are history: `decide` merges by key, and each `apply --rulings` run keeps its own record. `status`, `decide` and `report` read one function for what is open, so a `debt` or `not_affected` ruling closes its finding for the gate, and a site gets one debt entry. The report and the review context name the versions that the lock file holds, and the review context gives the changelog range and the repository of each updated package. The Summary of `deps.md` names every update that broke the build or the tests, gate or not. After an `apply --rulings` run, `deps.mjs status` names the rescan first, then a new ruling for each finding still open. The report and the records are committed before the review, so only the review record follows the reviewed commit and the archive's check passes. Each `deps.mjs` command prints a short object with a `report` and the path of its record, never the record. The session records a missing setting in the change's worktree, and `check` asks for the registry's `debt.root` and reports an integration branch that is not pushed. The review context puts the lock file in the review's scope and asks no new test for a version update whose suite passes. A dependency that only a workspace member declares is handled as transitive. At the root of a pnpm workspace a direct update runs `pnpm add -w`. The plan reads a pnpm lock file v5 version with its `_<peer>` suffix cut. The check for the main checkout works with git before 2.31, and a git that fails refuses the command. The target of an update is the lowest safe version: the lowest published release at or above every fix of the site that no known advisory of the package affects, from the registry and the OSV API; when they cannot be asked, the plan keeps the lowest fix and records why. The loop goes on while a site of any class has a patch or minor fix that no plan tried, and `converge` lists the new sites of every class. The reason of a debt entry says what the records show: not tried, tried and what happened, no fix, or major only. `report` writes the debt to the debt store itself, with its due date, resolves the ledger record at the store id, and refuses with the route when no `debt.root` is set; the Summary of `deps.md` lists the same debt, and `deps.mjs commit` commits the debt store with the records. The scan report names both counts with their units, and the plan report names a parent bump's moves. The OSV query runs from Node's own `fetch`, with no `curl`, stops after 30 seconds and follows the answer's pages up to 10; the registry call stops after 30 seconds too, and a timeout is a recorded failure. The plan reads an OSV range with its events sorted and its `limit` honored, as the OSV reference pseudocode does. A raised target records the advisory that sets the lowest fix and the advisories that hold the releases passed over, and the plan report names them. A site that is no gate finding and has only a major fix or none is recorded as judged (`skipped`), so it starts no round and its debt reason is `major only` or `no fix`. A parent bump's debt reason names the parents' moves, and a broken update's reason names its apply record, not a log path. The residual agent judges per item whether the update needs code edits (`edits`), and only then does `decide` name `stage`; its prompt names the worktree root of its paths. The review context ties each lock change to the update commit that made it, states the suite (and the build, when one ran) that passed after each update, and asks no new test for such an update unless the change edited code. A site whose registry or OSV check failed keeps the loop going while rounds remain, and its debt reason is `registry check failed`, never `major only`; no safe version is `targetCheck: "unsafe"`, an answer. A residual item carries the text of every advisory of its site. A debt title separates its ids with ", " and puts the reason after " — ". The review record of a dependency audit names `/adf:deps-audit <name>` as the next step. Yarn classic (v1) is not supported.
- The debt store's block index takes an optional `Due` column, before `Precedent`: the date a policy set for the entry. `debt.mjs add --due <YYYY-MM-DD>` writes it, `debt.mjs list` returns it as `due`, and `debt.mjs check` refuses a cell that is not a date.
- The settings key `deps`, which `/adf:init` asks for: the package manager, the build command, the runtime scope, the round limit, and the packages and advisories the audit leaves alone, each with an end date.

### Changed

- `adf-english-check` knows `deps.mjs` as a core script that commits: `settings --commit` commits the settings, `settings --debt-root --commit` the debt tree's root index, and `commit` commits `deps.md`, the records of the audit and the debt tree at the registry's `debt.root`.
- `/adf:update` adds the `.gitignore` lines the flow needs and that the project lacks, as `/adf:init` does. This release adds `adf/changes/**/deps/logs/`, which also ignores the logs of an archived change.

### Fixed

- `/adf:quick` and `/adf:deps-audit` run the archive preflight (`preflight.mjs --phase archive`) before the archive steps, as the archive instruction states. Like `/adf:archive`, they now record an `archive` session in the ledger, so the metrics count the archive time of a quick or deps change as the `archive` phase, not as `end`.
- A dispatch prompt whose rules forbid the agent any dispatch, such as `ai-review`, `ai-fix` and the read-only roles, no longer carries the frame's rule to dispatch every agent in the foreground.
- The format command of the settings no longer runs on lock files or on Yarn Plug'n'Play files (`.pnp.cjs`, `.pnp.loader.mjs`, `.yarn/`). A commit still holds them.
- `settings.mjs set --commit` on the main checkout refuses before it writes the settings file, so the refusal leaves no uncommitted file behind.

## [0.23.0] — 2026-12-08

### Added

- `levelModels` in `adf/settings.json`: the model of each capability level, for each runtime. `settings.mjs models` reads and records the map of the runtime that runs it, and `/adf:init` asks for it. A level with no entry runs on the runtime's choice, as before.
- The dispatch scripts print `model` next to the agent when `levelModels` maps the level, in Claude Code and in Codex, and the runtime pages pass it to the dispatch tool. The agent files no longer claim that the orchestrator chose the model.
- `verify.mjs doc-edit`: a doc drift whose stale side the `verify c4` agent can fix carries a patch. The script checks it, and `doc-edit` applies and commits it before the record, with no approval, then runs the checks again and the suite on a stale record. A patch changes only the text of tracked files: never a path that starts with a dot, such as `.claude/` or `.github/`, and under `adf/` only the change's `design.md`. `doc-edit` checks the section, the reply and `c4.diff` again before it writes, and a failed commit takes the edit back. The verdict waits for it; a decline is the developer's ruling on `doc-edit`. A drift with no patch stays a warning.
- `sharedFiles` in `adf/settings.json`: the files many changes edit, such as locale files. `/adf:init` writes an empty list; an absent key reads as one. A glob with a leading `./` or a trailing `/` matches no file, and the settings refuse it.
- `reviewMode` in `adf/settings.json`: how apply reviews the code, `per-task` (each task, each group merge, then the final review) or `final-only` (one final review of the whole change and one fix loop). Null, the default, reads as `per-task`. The first apply preflight of a change writes the mode to its ledger as a `review-mode` record, and every later script reads that record: a later edit of the key never moves a change in flight, and a change whose apply started before this release stays `per-task`. `preflight.mjs` and `apply-status.mjs` report `reviewMode`.
- In review mode `final-only`, `dispatch.mjs` refuses every task review, task fix, merge review and group fix loop by name, in `plan`, `prompt`, `attempt`, `reply` and `round`, and so do `reply.mjs check` and the tree guard's snapshot; a done `impl` result says `next: tick`. `apply.md` has a sixth part, `final-only`, listed only in that mode.
- In review mode `final-only`, `tasks.mjs tick --plan-task` ticks a task on its last accepted `impl` result: done, with a passing covering run. For a test-first task with `testFirstShares` a list, the tick runs the test-first proof first and returns it as `proof`; a false proof does not refuse the tick.
- In review mode `final-only`, the final review's prompt carries every task of the plan, or of the apply round, with its Files and acceptance items, the implementers' concerns and the test-first proofs. Its reply answers each task's acceptance items; an item with no test is a finding of that task, `important` in a test-first task, `minor` in another. A task whose proof shows that its new test passes without the code adds a `critical` finding to the final review's result. With `testFirstShares` null, or when the proof the flow kept stopped with an error, the reviewer runs the proof of that task.
- `/adf:init` asks for the review mode and records it. Run `/adf:init` once in a project set up earlier to choose it; until then apply runs `per-task`, as before.
- `adf-english-check` 0.9.0: the hook checks `verify.mjs doc-edit`: the files `c4.diff` changes and the lines it adds.
- `adf-jira` 0.7.0: the profile records the issue link types and, per issue type, the create-screen fields and the allowed priorities. `/adf-jira:setup` asks for the debt epic, the priority rule at creation and its justification line, the assignee of a new issue, the link type names and the consolidation resolution, and records them in `conventions.md`.
- `adf-jira` 0.7.0: a default link table, `references/links.md`, for `task`, `epic`, `bulk`, `comment` and `sync-debt`. A relation is always a Jira link, never a key in a comment.
- `adf-jira` 0.7.0: `/adf-jira:versions` creates, renames, dates and releases project versions, the unresolved issues moved, behind the two-phase plan gate.
- `adf-jira` 0.7.0: `sync-debt state` reads Jira, read-only: each group's issue, the groups whose issue is closed, unknown or outside the allowlist, the candidates (open children of the debt epic and open bugs no entry holds) and the issue keys the entries name.

### Changed

- `group-merge` returns `mergeReview`, `required` or `skip`, with its `reason`, and cuts the review package only when the review is required. A merge needs no review when the group committed nothing, in review mode `final-only`, and for a group of one task whose task review loop is clean and with no merge resolver (#31). `group-finish` refuses a group whose required merge review has not left its loop clean, and a group whose merge review ran and did not leave its loop clean, whatever the rule says. When the rule cannot be read once the merge is made, the merge stands, and the error names the merge commit: run `group-merge` again once the cause is fixed.
- Apply is complete only once the final review's loop is clean, in both review modes. `apply-status.mjs` reports that loop as `final`, with what keeps it from clean, and the report names the review mode.
- The metrics record names the change's `reviewMode`, and the retrospective's input names the mode of each change. A recorded mode that is no review mode reads as `per-task`, and the record leaves out the key. In review mode `final-only`, `lateCaught` is gated by the final review loop's last result, `prematureDone` has no value and `efficiency.roundsPerTask` is null, never 0. The wave-1 fan-out also counts a group whose merge commit is on the change branch, in both modes.
- The plan writes **Behaviour and acceptance** as a list, one checkable behaviour per item. `plan-lint` warns (`acceptance-list`) on an open task whose field is not a list, and `plan.mjs reopen` shows the warning.
- A reply composed under the prompt of an earlier version and recorded after the update is refused once for a missing `acceptance`, `classes`, or `defectClass` and `instances`. The retry uses the new prompt.
- `verify c4` fails a path of a new mechanism that nothing exercised, unless the reply cites a committed line of the change's files that records why no test can cover it; with that line it warns. The plan instruction asks a step checked by reading to state that reason on its line.
- `adf-jira` 0.7.0: `task`, `epic` and `sync-debt` set the priority and the assignee at creation by the rules in `conventions.md`. The estimate stays the developer's.
- `adf-jira` 0.7.0: `sync-debt` groups the debt as much as possible. An entry joins a group or a candidate while its issue is in the initial status, an issue written by hand included. The script owns one block of the description and keeps the rest. A new group carries a priority, a justification line and `Relates` links to the keys its entries name. The debt epic comes from `conventions.md` as `--epic`; `config.debtEpic` stays accepted.
- `adf-jira` 0.7.0: `worklog` reads `conventions.md` first; `local.md` may override a team rule.
- `adf-jira` 0.7.0: `apply-plan.mjs` refuses a plan with a link type the profile does not list, or with a missing or not allowed priority on a create row. The summary prints every link as `A <outward text> B`.

### Removed

- `adf`: the apply handoff threshold. The `records` part of `apply.md` no longer tells the orchestrator to stop for a fresh session at a group boundary, and the part is read once, with `start`. The `handoff-threshold` item leaves the retrospective's waiting list, and the retro prompt no longer names it first. The `handoff` record of a blocked group stays.

### Fixed

- The review stage accepts a fix commit that changes a variant test of the finding's file, such as `Name.variant.spec.tsx` for `Name.tsx`.
- A group with no commits counts as merged. When its branch is still at the change branch's HEAD, the branch gets one empty commit, `chore(adf): group <n> of <change> has no commits`, so the merge commit has two parents. A rerun of `group-merge` repairs a merge commit with one parent that an earlier version made, while the group branch exists. After `group-finish` removed the branch, the rerun throws `branch … does not exist`; run `group-add`, then `group-merge`.
- In an apply round after a verify `FAIL`, the dispatch and the tree guard put the round's task in the change worktree when the round has one group of its own, as the schedule does. Before, the implementer went to a group worktree that did not exist.
- The tree guard reports a move in another change's worktree or in a worktree of no change as `foreign`: a commit, an uncommitted edit, a branch switch, a rewind or a removed worktree. Such a move fails the round only when it touches a file that the round's tasks name, and the report names those files. The main checkout and the change's own worktrees keep the old rule.
- A task review answers each acceptance item of the plan with the test that exercises it, and a script checks each named test. An item with no test is a finding: `important` in a test-first task, `minor` in another. Before, a behaviour that no test exercised reached verify.
- A fix states the defect class of each open finding of a review (an `F<n>`) and every instance it found, and a script checks each instance against the fix's commits and the task's files. An instance left outside them is a concern. A re-review answers `not-addressed` with each place the fix missed, and the next fix sees them. Before, a fix closed the one place a finding named.
- The fix task of an apply round after a verify `FAIL` carries a `**Defect class:**` field: the class and each instance as `path:line`. `plan.mjs reopen` refuses a task without it, or with an instance outside the task's Files.
- A review-stage fix states the defect class of its finding and every instance, and may change the files of the instances it fixes in its one commit. A place left in code from before the change goes into the next round's input.
- The `plan-symbols` gate also checks what the plan names at the fork point of the change's base: a path, a symbol or a `Modify:` identifier that is in the worktree but not there, and that the change did not make, is `not-at-base`. The finding names the base ref and the fork point, and the apply preflight's refusal says that an untracked file or a local edit is no plan error: commit it on the change branch, merge the base into the change branch, or remove it. At propose, an identifier a `Modify:` bullet names must be in its file (`content-missing`, a warning). A change with no base is refused at propose too. Before, a plan step could edit content that only another open merge request adds.
- Verify's `deltas` check passes a capability at `needs sync`, the normal state before archive; its summary still names the capabilities. Before, every change with a delta spec read `PASS WITH WARNINGS`. A verify warning opens no work: it is for the developer to read.
- A reply's test count comes from its last covering run that printed a count line. A run with no count line after it, such as a type check, adds no implementer concern and no verify warning; a reply none of whose runs printed one still gets both. A done reply whose last counted run failed is refused.
- `verify.mjs skill-edit` runs the whole suite when the skill edit makes the apply test record stale, as `verify.mjs run --suite` does. Before, an approved skill edit left a failing `test-record`.
- A reply refused for no reply file keeps `prose` in `attempts.jsonl`: the turns of the agent's last run, its turn ceiling, the stop reason and the last 20 lines of its text, read from the agent's transcript. An agent that hit its turn ceiling is now told apart from one that skipped the write. The retrospective's input lists these refusals per change and counts them. A refusal logged before the field counts too; its entry says that the run was not recorded, and it never counts as one at the turn ceiling.
- The copy of `attempts.jsonl` that `/adf:archive` commits names no machine path. In each event, the change worktree and the main checkout become `.`, the home directory `~`, and a transcript directory outside the home `<projects>`. The live log keeps the paths.
- The copy of `attempts.jsonl` that `/adf:archive` commits also replaces each checkout's transcript key, its path with every separator as a dash, with `<key>`. Before, a refusal whose transcript read failed kept the user name in that key.
- `lateCaught` counts each fix task of an apply round. `prematureDone` counts an apply round whose verify FAIL repeats a check of the round before, and a review round that finds the file of a fixed finding again. `lateCaught` reads the archived `ledger.jsonl`, and `prematureDone` reads it and the archived `review.md`, so both apply to the changes already archived.
- The metrics' `compliance` no longer reports a missed wave-1 fan-out for a change with an apply round. Each run counts only its own groups that are not frozen: the first apply, then each apply round of the ledger with the row it added.
- A later fix that shares only a file of `sharedFiles` with a change no longer counts in its `fixesAfter`; the diff size still counts the file. The sidecar lists those fixes in `sharedOnly` and each counted fix's files in `fixLinks`, and it does not compare the two fix metrics with a window under other shared files.
- `adf-jira` 0.7.0: a rerun of a plan creates no second issue and posts no second link. `track` writes the key of a created issue into its entries even when a later step of the row failed.
- `adf-jira` 0.7.0: `/adf-jira:setup` works on an instance with issue linking disabled.

### Upgrade from 0.22.0

Run `/adf:update`. The new settings keys are optional: with none of them set, a project works as before.

- `/adf:init` asks for the review mode (`reviewMode`) and the level models (`levelModels`). Or record them with `settings.mjs set`. `sharedFiles` is set the same way when a locale or other shared file inflates `fixesAfter`.
- A change in flight keeps the `per-task` review mode. A reply composed under the earlier prompt may be refused once for the new required fields; the retry passes.
- A change with no base is refused at propose.
- `adf-jira` 0.7.0: run `/adf-jira:setup` again, so that the profile records the link types, the create-screen fields and the priorities. Write the debt epic, the priority rule and the assignee rule in `conventions.md`.

## [0.22.0] — 2026-11-20

### Added

- `adf/settings.json`: the project's values (check commands, worktree copies and the other values of the planning guide) in one file under a schema, `schema/settings.schema.json`. `settings.mjs show|get|set` reads and records them. `/adf:init` and `/adf:quick` record each value through it; no skill edits a file by hand.
- `adf/guide.md` holds the prose of the old planning guide, and `adf/review-prompt.md` is the project's own review prompt. `/adf:init` writes a first version of each.
- `/adf:update` moves a project from `openspec/` to `adf/`: it runs `git mv openspec adf`, converts the planning guide into the settings and the prose guide, moves the review prompt, and lists the tracked files outside `adf/` that still name `openspec/`. A value the settings cannot take stays in `adf/guide.md`, and the update says so.
- The freeze: the move waits while a change is in flight. `apply` names each such change and writes nothing.
- `metrics.enabled` in the registry, the switch for the change's metrics record. `/adf:init` asks for it, and `metrics.mjs switch` records it. With `false`, archive writes no record and fetches no price page, and the retrospective says the window has no records. A registry without the key has metrics on.
- The guide page on metrics says what is collected, where it is kept and what leaves the machine.
- `suite.mjs wait`: the whole-suite run writes a run marker, and the wait reads it. Apply's report refuses without a marker. The metrics record the time the result was read and the idle time.
- `tasks.mjs tick --evidence <file>`: a task with no code, such as a benchmark, closes on a recorded evidence file. A group with no commits merges with an empty merge commit.
- `## Failed-tests command` in the planning guide, now `failedTestsCommand` in the settings: the base check runs only the failed tests again.
- The implementer, fix and ai-fix prompts carry the project's check commands.
- `workspace.mjs suggest --type`: the quick task takes its branch type from `--type`, the name prefix or the tracker. With none of them, quick asks and shows the estimator's proposal.
- `adf-english-check` 0.8.2: its defaults name `adf/`, and its first config migration rewrites each `openspec/` glob to `adf/`.

### Changed

- The flow's directory is `adf/`, not `openspec/`, and the commit scope of the flow's records is `adf`. The retrospective, the metrics and the old-base spec read find history under both directories.
- The core's files are no longer host files: `/adf:update` does not merge them into the project.
- `subagent-cache-ttl` is decided: dispatched agents keep the five-minute cache.
- The sweep finding ids of round k are `R<k>-S<n>`. Round 0 keeps `S<n>`.

### Fixed

- The tree guard reports a move the round could not cause as `foreign` and does not fail the round: a fast-forward of a protected branch, or a commit in another change's worktree that the records of that change name. An uncommitted edit always fails the round.
- An unverifiable item ruled `fix` enters the task fix loop.
- The apply preflight refuses when a `tasks.md` item has no plan task.
- The plan-symbols gate checks `Create:` only for tasks not yet done.
- A change run from a shared orchestrator session counts only its own agent trees in its metrics. When the share is unclear, the transcript numbers are `null` with a reason.
- A task review that ended in rulings counts as passed for `lateCaught`.
- The core runs a plugin's provider with its own node (`process.execPath`), not the `node` on `PATH`. The retrospective's `window` step stops when the knowledge provider fails.
- `/adf:init` in a worktree finds the copy candidates in the main checkout.
- The Superpowers gate uses the same install lookup as the other plugins, the main directory's record first.
- The session-start notice asks the remote again when the cached tag is the pinned one.
- `/adf:quick`: the start comment names each correction once, and the filter keeps a debt entry that mirrors a named tracker key and marks it.
- `adf-jira` 0.6.1: a hand-off assigns the issue to the developer only when Jira does not offer the transition otherwise. An issue with a required field on the transition screen is skipped with a reason.
- `adf-memory` 0.2.3: the log takes its author from `git var GIT_AUTHOR_IDENT`, and the flow never changes `git config`.
- `adf-postgres` 0.2.2: its refusal names `worktreeCopies`.

### Upgrade from 0.21.0

Archive or drop every change in flight first: the move to `adf/` waits for them. Then run `/adf:update`. Release 0.21.0 plans the update, so its plan does not show the move; `apply` of 0.22.0 makes it and reports it. Fix the files it lists that still name `openspec/`.

## [0.21.0] — 2026-11-05

### Added

- `/adf:quick`: a short cycle for a fix that changes no behaviour. It runs from a tracker key, a phrase or the open bugs to a merge request, then `/adf:land`. It writes one `quick.md`, runs only the affected tests and one review round.
- The quick task can gather the tracker and the debt store. It drops large items, an agent estimates the rest, and the developer selects.
- `## Affected tests command` in the planning guide. `/adf:init` proposes it, and `quick.mjs tests` runs it on the changed files of the branch.
- Contract 1.11: the tracker operation `bugs`. `scope.mjs gather --bugs` lists the open bugs and the open debt defects.
- `adf-jira` 0.6.0: the `bugs` operation, the newest updated bugs first.
- Contract 1.10: the `forge` operations `open` and `finalize` take `links`. The merge request description starts with a link to each tracker issue and debt entry of the scope.
- `adf-gitlab` 0.7.0: renders the links. A debt entry links to its file at the merge-base commit.
- The metrics record names its cycle, `full` or `quick`. `/adf:retro` reports quick changes as their own group.

### Changed

- The core schema is named `full`. A change whose metadata says `adf` reads as `full`.
- The merge request body no longer has to name the scope keys. The archive key check counts the keys of the links.
- A forge plugin declared before contract 1.10 gets the links at the top of the body at `finalize`.
- The retro aggregates and the delta cover full changes only.
- `/adf:land` gives the tester of a quick change its `quick.md`.

## [0.20.0] — 2026-11-04

### Added

- Codex support. The package runs in Codex as well as in Claude Code.
- Codex runs the hooks of `adf`, `adf-english-check` and `adf-npm-workspaces`.
- `adf-jira` finds the `adf` core in the plugin cache of each runtime.
- `/adf:retro` dispatches its agent in the form of the current runtime.
- The Codex marketplace, `.agents/plugins/marketplace.json`. Install with `codex plugin marketplace add romant094/agentic-dev-flow --ref v0.20.0`.
- A Codex manifest for each plugin, generated from its Claude Code manifest by `scripts/manifests.mjs`.
- The session-start notice of a new release and the pull step of `/adf:update` work in Codex.
- When a re-point of the Codex marketplace fails, the flow restores the marketplace record.
- `runlog.mjs collect`: it packs the sessions and the change records of a run into one archive for the maintainer. The archive holds no credential files and no private keys.

### Changed

- The commands are skills that both agents read. In Codex, invoke the skill by the name that `/skills` lists, for example `adf:init`.
- The scripts print the real plugin paths, and they name the agent tools of the current runtime.
- The flow reads the session id and the metrics by runtime. The flow does not read Codex sessions for metrics yet.

## [0.19.0] — 2026-11-04

### Added

- `/adf:update`: one merge request that moves the project to the latest release, or to the tag that `--to` names. It pins the new release, migrates the plugin configuration in the registry and merges the host files.
- The session-start notice. It tells you when a newer release exists, or when the installed release is not the pinned one. It runs git with a timeout, and it caches a failed check.
- The pull step of `/adf:update`: it installs the pinned release for a teammate or for a user-scope install. It runs `claude plugin update` for an installed plugin and `claude plugin install` for the others. When an install fails, it restores the settings file.
- `/adf:update` removes its temporary clones by script.
- Contract `1.9`: a plugin can declare migrations of its `config`, which `/adf:update` runs.
- One package version for the core and all plugins, in `metadata.version` of `.claude-plugin/marketplace.json`. `scripts/check-release.mjs` checks it against the plugin versions and the tag.
- The scripts report the plugin root that they run from. The report works when the Claude Code home is a symbolic link.

### Changed

- `adf-english-check` 0.8.0 checks the files of the commit that `/adf:update` makes.

### Fixed

- The flow finds a plugin that is installed for the main checkout when it runs in a worktree. A command that runs in a worktree also counts a project or local install record of that worktree.
- The flow finds a plugin that a trusted project enables with no install record, in the plugin cache.

### Upgrade from 0.18.1

Release 0.18.1 has no notice and no pull step. Do these steps once:

1. Move the `ref` in `.claude/settings.json` to `v0.19.0`, in a merge request of its own.
2. After the merge, each developer pulls the integration branch.
3. Each developer starts one Claude Code session in the project, then closes it.
4. Each developer runs `claude plugin update <id> --scope project` for each enabled plugin of the package.

From 0.19.0 on, the session start tells you when to update, and `/adf:update` does the rest.

## [0.18.1] — 2026-11-02

The first working release. Name `v0.18.1` as the `ref` of the marketplace. Do not use `v0.18.0`: its commit fails two tests.

### Added

- The core `adf`, on Superpowers, with no openspec CLI. Its commands are `/adf:init`, `/adf:add`, `/adf:remove`, `/adf:propose`, `/adf:apply`, `/adf:verify`, `/adf:review`, `/adf:archive`, `/adf:land` and `/adf:retro`.
- The main cycle: propose, apply, verify, review and archive. Each change has its own branch and worktree.
- The extension contract `1.8`, with the optional declaration field `requiredConfig`.
- The plugins `adf-gitlab` 0.6.0, `adf-english-check` 0.7.0, `adf-memory` 0.2.1, `adf-maintainer` 0.1.0, `adf-npm-workspaces` 0.2.0, `adf-postgres` 0.2.0, `adf-prisma` 0.1.0 and `adf-jira` 0.5.0.
- A checklist to switch a project from its own change flow to ADF, in one stage after a freeze.
