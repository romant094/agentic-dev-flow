# Iteration 30 — Extra rounds

## Goal

Fix the open defects that cost an extra round of apply, review or verify: #69, #70, #75, and #32
together with #11.

## Intent

On 2026-12-07 the developer ordered the open bug fixes by severity. This iteration takes the
second group, after the flow blockers of iteration 29. No defect here stops a run. Each one costs
a round that an earlier check could save, or tokens that a cheaper model could save:

- In three changes on adf 0.22.0, verify c4 failed after every review passed. Each defect was a
  behaviour that a task's acceptance named and no test exercised (#69). One change needed two such
  apply rounds.
- A fix closed the instance that a finding named and left the same defect elsewhere, so the next
  check opened another round (#70). It happened in an apply round after a verify `FAIL` and in the
  review stage.
- A plan step edited content that another open merge request adds. Apply found it only when the
  task ran (#75).
- Every capability level ran on the session's model. One headless benchmark ran 14 subagents and
  8.3M tokens on the top model, the `mechanical` level included (#32, #11, N13 of iteration 14b).

The project rule decides the form of each fix. When the model gives data, it replies in JSON under
a schema the flow owns, and a script checks the reply and computes what follows. Prompt wording
alone is the fallback where no script can check the data.

The developer was not available when this record was written. Every open choice is the
designer's, and `## Decisions` lists them for review.

## What exists (checked 2026-12-07, at 998e42b)

- **The task review (#69).** `schema/prompts/reviewer.md` tells the reviewer to read the diff
  against the task's **Behaviour and acceptance**. Nothing maps an acceptance item to a test.
  `schema/task-review.schema.json` holds `role`, `summary`, `findings` and `unverifiable`, the same
  shape for `review`, `final-review` and `merge-review`. `lib/reply.mjs` `review.compute` numbers
  the findings (`routeFindings`) and computes the verdicts and the result (`resultOf`). The task
  review prompt (`scripts/dispatch.mjs` `promptFor`) carries the task, the worktree, the files in
  scope, the plan path, the range, the review package and the test-first proof. It does not carry
  the acceptance items.
- **A finding that a script adds.** `lib/loop.mjs` `withProofFinding` adds a critical `tests`
  finding with `source: 'tdd-proof'` to a task review's result when the new test passes without the
  task's code. `scripts/dispatch.mjs` `withRecords` applies it when the reply is recorded. This is
  the precedent for a script-made finding.
- **The acceptance field of a plan task.** `lib/plan.mjs` `parsePlan` records only the line of
  `**Behaviour and acceptance:**` (`LABELS.behaviour`). Plan-lint (`lintPlan`, kind
  `missing-field`) checks that the field is there, not its form. The template
  (`schema/templates/plan.md`) gives the field as one line of prose.
- **Verify c4.** `schema/verify-c4.schema.json` `exercised[]` names what exercised each path of a
  new mechanism. `exercisedBy: null` becomes a warning (`lib/verify-reply.mjs`). This is the check
  that found the #69 defects, after the reviews.
- **A test file.** `lib/tdd-proof.mjs` `isTestFile` (`TEST_FILE`) recognises a test file by its
  path.
- **The apply fix (#70).** A `fix` dispatch replies under `impl.schema.json` (commits, test runs,
  concerns). `lib/reply.mjs` `implFacts` checks the commits, the runs and the scope. Its prompt is
  the `implementer.md` skeleton with `Open findings` (`lib/loop.mjs` `openFindings`,
  `renderFinding`). Nothing asks for the other instances of a finding's defect.
- **The re-review (#70).** `re-review.md` says that a finding removed only in part is not
  addressed. It also limits `findings` to new breakage in the fix diff and sends what is outside
  the diff to `outOfScope`, which goes to the final review. `re-review.schema.json` `previous[]`
  holds `id`, `status`, `file` and `line`. `lib/reply.mjs` `reReview.check` checks that `previous`
  answers the open set exactly.
- **The apply round after a verify `FAIL` (#70).** `schema/instructions/apply.md` ("An apply
  round after a verify FAIL") has the orchestrator write the fix task. `plan.mjs reopen` appends
  it (`lib/plan.mjs` `addRoundTask`) and refuses a task that adds a plan-lint error. No field
  names the class of the defect or its instances.
- **The review stage fix (#70).** `ai-fix.md` answers one finding in its one file with the
  smallest change. `review-fix.schema.json` holds `finding`, `outcome`, `sha`, `failureMode` and
  `argument`. `lib/review-state.mjs` `fixCommitErrors` refuses a commit that touches a file other
  than the finding's file and its tests (`isTestOf`). `fixPlan` runs the fixers one at a time
  (`next`). The round-2 reviewer reads only its input file (`ai-review.md`). `lib/review.mjs`
  `previousBlock` puts each earlier finding's state and failure mode into that input.
- **The plan gates (#75).** `schema/instructions/plan.md` says that the `plan-symbols` gate
  resolves "every symbol, file and path named in a task's **Files:** and **Interfaces:** blocks".
  The code does less. `lib/plan-symbols.mjs` `checkPlanSymbols` checks the paths and line ranges of
  the Files bullets and the `Consumes` symbols. `parseFileBullet` keeps no symbol of a Files
  bullet's text. A `Consumes` symbol that is not in its path passes when it is anywhere in the
  repository.
- **Where the gate looks (#75).** `lib/plan-symbols-repo.mjs` `runPlanSymbols` reads the working
  tree of `--root` (`existsSync`, `readFileSync`, `git grep`). An untracked file, or a branch merged
  into the change branch, counts as present. `baseRef` is resolved only for `--phase apply`, for
  `branchChanges`. The gate runs at `changes.mjs done plan` and `propose.mjs commit`
  (`lib/propose.mjs` `RUNNERS['plan-symbols']`) and in the apply preflight (`lib/preflight.mjs`,
  `--phase apply`). `cliGate` passes a finding with `severity: 'warning'` as a warning.
- **The base of a change (#75).** `lib/workspace.mjs` `create` forks a change from the
  integration branch or from the current branch, and the change metadata records it as `base`.
  The plan instruction's risk check (`## Risk Reconciliation`) covers the design's risks only.
- **The level agents (#32, #11).** `plugins/adf/agents/{mechanical,integration,architecture}.md`
  set `name`, `description`, `effort` and `maxTurns`. Their text says "The orchestrator chose the
  model for this dispatch", but no script and no instruction passes a model.
- **How a dispatch names its agent (#32, #11).** `lib/dispatch.mjs` `planDispatch` gives
  `agent: adf:<level>`. `dispatchAgent(level, runtime)` gives `{ agent }` for Claude Code and
  `{ reasoningEffort, preamble }` for Codex. `dispatchFields` serves the scripts that write their
  own prompt files: `lib/quick.mjs`, `lib/scope.mjs`, `lib/land.mjs`, `lib/retro-run.mjs`.
  `scripts/dispatch.mjs` `forRuntime` prints the plan. `scripts/verify.mjs` `prompts` passes only
  `agent`, or `level` and `reasoningEffort`.
- **The runtime pages (#32, #11).** `schema/runtimes/claude-code.md` maps `agent` to
  `subagent_type` and says nothing of a model. `schema/runtimes/codex.md` says "Leave `model`
  unset. The flow never names a model." `apply.md` says "Which model runs a level is the runtime's
  choice; flow text never names a model or a vendor." That sentence is in the `dispatch` part,
  which holds about 16.3 KB against the 16 KB limit that `changes.spec.mjs` checks.
- **Claude Code (docs read 2026-12-07).** A plugin agent's frontmatter supports `model`. The
  model of a subagent comes from, in order: the Agent tool's `model` parameter, which takes an
  alias and not a full model id or `inherit`; the definition's `model`; the environment variable
  `CLAUDE_CODE_SUBAGENT_MODEL`; the session's model.
- **Settings and registry (#32, #11).** `adf/settings.json` (`schema/settings.schema.json`,
  `lib/settings.mjs`: `DEFAULTS`, `setSetting`, `renderSettings`) holds the values the scripts
  read, one key per value, under a schema the flow owns. `renderSettings` shows every key to the
  plan and verify agents. The registry `.claude/adf-extensions.json` (`lib/registry.mjs`
  `validateRegistry`) is the extension contract's file, with its normative text in
  `contract/README.md` ("The registry"). Iteration 33 adds the review mode to the settings file.
- **Metrics (#11).** The metrics record already keeps each dispatch's level and model, read from
  the transcripts (`lib/metrics-facts.mjs`, `metrics.schema.json` `dispatches[]`).
- **Init (#11).** `/adf:init` (`skills/init/SKILL.md`) asks for a settings value through
  `settings.mjs get` and `set`, and for the metrics switch through `metrics.mjs switch [--set]`.
  `lib/runtime.mjs` `detectRuntime` names the runtime that runs a script.
- **Parity.** `scripts/parity/lib/replay-replies.mjs` builds the `T<n> review` and `ai-fix`
  replies of a replay from the origin's records and lists a field it supplies under `injected`.
  `scripts/parity/origin-plan-symbols.mjs` compares the gate with the origin's and accepts only the
  differences that the lessons file explains. A gate that refuses an origin artifact is a replay
  difference, classified by `lib/replay-rules.json`.

## Approaches

### #69: the task review maps each acceptance item to a test

- **Picked.** The script numbers the task's acceptance items from the plan and puts them into the
  task review prompt. The reviewer answers each item once, with the test that exercises it, or
  null. The script checks the test, and turns each null into a `tests` finding. The plan writes
  acceptance as a list, and plan-lint warns on an open task whose acceptance is not one.
- Rejected: the issue's prompt-only form, where the reviewer writes the finding for a null.
  Nothing checks that every item is answered, and a reviewer that skips an item is not seen.
- Rejected: a per-item proof that runs the named test without the task's code. The test-first
  proof does this once per task already; a run per item multiplies the cost.
- Rejected: split a prose field into sentences. A sentence is not a stable item, so the count the
  script checks would change with the wording.

### #70: a fix covers its defect class

- **Picked.** Each fix reply states, for each finding it answers, the defect class, the search it
  ran and every instance it found. The script checks each instance's file and whether the fix
  commit covers it. The re-review addresses a finding only with no instance missed. The task of an
  apply round after a verify `FAIL` carries a `**Defect class:**` field, which `plan.mjs reopen`
  checks against the task's Files. A review-stage fix may change the files of the instances it
  lists, in its one commit.
- Rejected: the issue's prompt-only form in `apply.md` and the fix prompts. Nothing checks it, and
  the extra rounds came from fixes that already reported done.
- Rejected: the re-review searches the change for each class itself. The re-review is scoped to
  the fix diff by design. The search is the fixer's work, and a second search doubles it.
- Rejected, for the review stage: each instance in another file becomes a new finding of the
  round, with a fixer of its own. It adds fixers and state for the same commits; one commit per
  class is simpler to review.

### #75: the plan finds content that the base lacks

- **Picked.** The `plan-symbols` gate also resolves at the fork point of the change's base, the
  merge base of the base ref and HEAD. A path or symbol present in the worktree but absent at the
  fork point is a `not-at-base` finding, unless an earlier or a done task of the plan made it. At
  propose, each identifier that a `Modify:` bullet names must be in its file, unless the task's
  Interfaces names it (`content-missing`). The plan instruction tells the planner to name the
  content a step edits, and to stop for the developer when a step needs work the base lacks.
- Rejected: prose in `plan.md` alone (the issue's first proposal). The planner of #75 believed the
  content was there; prose does not catch a wrong belief.
- Rejected: ask the forge for the open merge requests that touch the plan's files. It needs a new
  contract operation and a network call, and git already holds the answer for content.
- Rejected: scan every remote branch that the base does not contain for the plan's files. It is
  slow on a busy remote, noisy on shared files such as a lock file, and it finds overlap, not
  dependency.

### #32 and #11: a capability level runs on a model of its own

- **Picked.** A settings key, `levelModels` in `adf/settings.json`, maps a level to a model for
  each runtime. The dispatch scripts print `model` next to the agent. The orchestrator passes it to
  the runtime's dispatch tool: the Agent tool's `model` in Claude Code, `spawn_agent`'s `model` in
  Codex. A level with no entry prints no model and runs on the runtime's choice, as today.
  `/adf:init` asks for the map of its runtime, and `settings.mjs models` records it.
- Rejected: `model:` in the frontmatter of the plugin's agent files (#32, option 1). It names
  models in the plugin, fixes one choice for every host and runtime, and a host cannot change a
  plugin file.
- Rejected: a `levels` block in the registry (#11, proposal 1). The registry is the extension
  contract's file. Since iteration 25, a value that a script reads lives in `adf/settings.json`,
  under a schema the flow owns and written by `settings.mjs`. The review mode of iteration 33 goes
  there too, so the settings of how the flow runs stay in one file.
- Rejected: `CLAUDE_CODE_SUBAGENT_MODEL`. It gives one model to every level, in Claude Code only.

## Decisions

The developer was not available. The calls below are the designer's.

### #69

- **The items.** `lib/plan.mjs` `acceptanceItems(task)` reads the field from its label to the
  next bold label, step checkbox, heading or rule, with HTML comments dropped. Each line that
  starts at column 0 with `- `, `* ` or `<n>. ` starts an item; a more indented line continues it.
  A field with no such line is one item, its whole text. The text after the label on the label's
  line is a lead-in, not an item, when items follow.
- **The plan form.** Plan-lint reports `acceptance-list` (warning) for a task whose `tasks.md`
  item is not ticked and whose field has no item line. A done task is not checked. It is a warning,
  not an error, so a plan in flight is never refused at its next preflight: a field with no item
  line is one item, its whole text, and the review still answers it. `plan.md` and the template ask
  for one checkable behaviour per item. `plan.mjs reopen` shows the warning for an apply-round task
  without a list. (Controller's ruling, 2026-12-08: warning, not error.)
- **The prompt.** A task `review` prompt carries the field `Acceptance`, the items numbered from 1.
  A new skeleton, `acceptance.md`, joins the `review` role's rules (`ruleSkeletons`).
- **The reply.** `task-review.schema.json` gets `acceptance: [{ item, test }]`, required when
  `role` is `review`. `item` is an integer from 1. `test` is `{ file, name }` or null: `file` is
  relative to the dispatch worktree, and `name` is the test's title as its file writes it.
  `lib/reply.mjs` refuses `acceptance` on `final-review` and `merge-review`.
- **The checks.** The reply answers every item exactly once and no other number. Each `test.file`
  exists in the dispatch worktree and is a test file (`isTestFile`), and its text contains
  `test.name`. A failed check refuses the reply, so the reviewer retries.
- **The finding.** `review.compute` adds one finding for each `test: null`, after the subject's
  highest id: `kind: quality`, `category: tests`, `source: 'acceptance'`, `item: <n>`, the item's
  text in `body`, `file` the task's first `Test:` path, else its first Files path, `line: null`.
  Its severity is `important` in a test-first task (RED and GREEN steps), so it goes to the fix
  loop. In another task it is `minor`, so it goes to the deferred list of the final review: a
  rename, a configuration edit or a documentation change can have an item that no test can cover.
- **The re-review.** `re-review.schema.json` `previous[]` gets an optional `test: { file, name }`.
  An `addressed` answer to an `acceptance` finding needs `test`, checked as above.

### #70

- **The apply fix.** `impl.schema.json` gets an optional `classes: [{ finding, defectClass,
  search, instances: [{ file, line, state, reason? }] }]`. `state` is `fixed` or `left`, and `left`
  needs `reason`. `lib/reply.mjs` requires `classes` for a done `fix` reply whose subject has an
  accepted review, except a consolidation's fix (`fix sweep r<k>`), whose unit is a duplicate pair
  that the sweep located already.
- **The checks of the apply fix.** Every open `F<n>` of the subject is answered once, and no other
  id. Each class has at least one instance. Each instance's file exists in the dispatch worktree.
  A `fixed` instance's file is among the files of the reply's commits. A `left` instance's file is
  outside the files in scope; an instance in scope must be fixed. Each `left` instance adds a
  script concern ("an instance of F3's class stays at `file:line`: `reason`"), so the status is
  `DONE_WITH_CONCERNS` and the orchestrator reads it. The result carries `classes`.
- **The fix prompt.** A new skeleton, `defect-class.md`, joins the rules of every `fix` but a
  consolidation's. It says: state each finding's class as the rule its code breaks; search the
  change and the code it calls for every instance; fix each one in scope; list them all.
- **The re-review.** Its prompt carries `Defect classes`, rendered from the result of the round's
  `fix` (the valid event of the same subject and round). `re-review.schema.json` `previous[]` gets
  an optional `missed: [{ file, line }]`. An `addressed` answer with a `missed` place is refused.
  `re-review.md` says: check each listed instance, repeat the search, and answer `not-addressed`
  with each place the fix left in `missed`. Such a place is never `outOfScope`. `openFindings`
  renders a finding's `missed` places from the last re-review, so the next fix sees them.
- **The verify-`FAIL` round.** The apply-round task carries `**Defect class:**`: one sentence of
  the class, then one item per instance, each a backticked `path:line`. `addRoundTask` refuses a
  task file without the field or without an instance, and an instance whose path the task's Files
  do not cover (`taskMatchers`). `apply.md` says it in its `finish` part. Plan-lint accepts the
  field in any task and requires it in none.
- **The review stage.** `review-fix.schema.json` gets `defectClass` and `instances: [{ file, line,
  state, reason? }]`, required when `outcome` is `fixed`. `fixCommitErrors` accepts a commit that
  touches the finding's file, the files of its `fixed` instances and their tests, and nothing else.
  Each `fixed` instance's file must be in the commit. A `left` instance is allowed only in a file
  that the review range did not change, which is code from before the change. `previousBlock` puts
  each fix's class and instances, `fixed` and `left`, into the next round's input, next to its
  failure mode. The round-2 reviewer can make a `left` place a finding.
- **The text of `apply.md`.** The `dispatch` part stays under its limit. The rules live in the
  skeletons. The part's skeleton list gains `acceptance` and `defect-class`, and another sentence
  of the part is shortened by as much.

### #75

- **The fork point.** `runPlanSymbols` resolves the base ref and `git merge-base <base ref> HEAD`
  at both phases. A change with no base is refused at both phases, as `--phase apply` is today.
  The checks get two injected readers: the text of a file at the fork point, or null, and a word
  search at the fork point.
- **`not-at-base`.** A Files path that is not `Create` must exist at the fork point
  (`git cat-file -e`) when it exists in the worktree. A `Consumes` symbol found in the worktree
  must be found at the fork point, in its path or else anywhere. The exemptions: a path that an
  earlier task creates, a symbol that an earlier task produces, and a path that a done task's Files
  name. At `--phase apply`, a path that the branch changed (`branchChanges`) is exempt too, as the
  line-range check exempts it today. A foreign branch merged during apply is a known limit.
- **`content-missing`, at `--phase propose` only.** Each backticked token after the path of a
  `Modify:` bullet that has the identifier shape (`IDENT`) is checked. `true`, `false`, `null` and
  `none` are skipped. The token must be a word of the file in the worktree, unless the task's
  Interfaces block names it in backticks, an earlier task produces it, or an earlier task creates
  the file. When the token is in the worktree file and the file is no done task's, it must also be
  in the file at the fork point, or the finding is `not-at-base`. The check does not run at
  `--phase apply`, so a change in flight is not refused at its next preflight.
- **Severity.** `not-at-base` refuses, like the gate's other findings. `content-missing` is a
  warning: the identifier shape is a heuristic and can be wrong, so the gate shows it to the
  planner and never blocks. The planner moves a new name into Interfaces, or names the right
  content. (Controller's ruling, 2026-12-08: `content-missing` is a warning.)
- **The instruction.** `plan.md` gets a short paragraph next to the risk check. A Modify bullet
  names in backticks the existing content its step edits. A step that needs content another open
  branch or merge request adds cannot run: the plan stops and tells the developer, who merges that
  work into the base first or starts the change from that branch (`workspace.mjs` base
  `current`). The sentence that claims the gate resolves every symbol of the Files blocks says
  what it now checks.
- **Parity.** `origin-plan-symbols.mjs` explains the two new kinds as deliberate, with a lessons
  row. `replay-rules.json` classifies a `not-at-base` refusal or a `content-missing` warning of
  an origin plan as `older-origin`.

### #32 and #11

- **The key.** `levelModels` in `schema/settings.schema.json`: an object with the optional members
  `claude-code` and `codex` (`RUNTIMES`), each an object with the optional members `mechanical`,
  `integration` and `architecture`, each a string with no whitespace. No other member. The default
  is `{}`. The description says that Claude Code's Agent tool takes a model alias, not a full id.
  The schema names no model.
- **No default map.** The plugin ships no model name. A level with no entry runs on the runtime's
  choice, so a project that sets nothing runs as today.
- **The print sites.** `lib/dispatch.mjs` gets `modelOf(levelModels, runtime, level)`.
  `dispatchAgent` and `dispatchFields` take the map and add `model` when the map gives one.
  `forRuntime` adds it in both runtimes. `scripts/verify.mjs` `prompts` passes it through.
  `lib/quick.mjs`, `lib/scope.mjs`, `lib/land.mjs` and `lib/retro-run.mjs` read the map from the
  root whose settings they read already.
- **The runtime pages.** Claude Code: pass the printed `model` as the Agent tool's `model`, and
  leave it unset when none is printed. Codex: the same for `spawn_agent`'s `model`. The agent files
  say that the project's settings may map the level to a model, and that the definition sets the
  effort and the turn ceiling. The `apply.md` sentence becomes: "A level's model is the settings'
  `levelModels` for the runtime, else the runtime's choice; flow text never names a model or a
  vendor."
- **Recording.** `settings.mjs models [--set '<map>'] [--root <dir>]` reads and records the member
  of the runtime that runs it (`detectRuntime`), and keeps the other member. It prints
  `{ file, runtime, models, recorded }`. `--set '{}'` records "the runtime's choice for every
  level", so `/adf:init` does not ask again. `/adf:init` gets a step after the metrics switch: when
  `recorded` is false, it asks which model each level runs on in this runtime, or none, and records
  the answer. Its report gets one line `Level models: <map>` or `Level models: the runtime's
  choice`.
- **The plan agent sees the map.** `renderSettings` shows `levelModels` like every key. The
  level stays a scope judgement, and the planner may raise a task's level when the cheap level runs
  on a small model.
- **The mechanical level keeps implementation tasks** when the host maps it to a cheaper model. An
  implementation task is a diff that is reviewed afterwards: its review runs at `integration` or
  above, and its fix goes one level up from round 2. The map is the host's choice and its cost.
- **Metrics.** No change: the record keeps each dispatch's level and model already.

### All issues

- **Version.** Only the core `adf` changes. Its version equals the package version and stays
  0.22.0 until the release. The entries go under `## [Unreleased]` in `CHANGELOG.md`. The contract
  does not change: no registry key and no point changes.
- **Parity replay.** `replay-replies.mjs` injects each new required field and lists it under
  `injected`. A `T<n> review` gets one acceptance entry per item, with the first test file the
  task's commit adds and the first test title in it, else null. An `ai-fix` gets the finding's own
  place as its one `fixed` instance and the finding's title as its class.

## Non-goals

- An acceptance map for the merge review and the final review.
- A check that the named test ran in the task's covering runs: a run record names a command, not
  its tests.
- A change to verify c4's `exercisedBy: null` warning; that is iteration 31 (#30).
- A forge operation that lists open merge requests.
- A model name anywhere in the plugin: no default map and no `model:` frontmatter.
- The model of a nested dispatch, an agent that dispatches its own agent. The runtime's rules
  apply.
- The rehearsal measure of #11 on a real change. It comes by use after the release, as the live
  check of iteration 27 did.
- The review mode setting, iteration 33.
- A change to which level a dispatch takes.

## Depends on

- Iteration 29: `isTestOf` (#68), which the widened review-stage fix check uses, and the
  single-group rule in `planDispatch` (#77), which the dispatch print sites pass through.
- Iteration 25: the settings file and `settings.mjs`.

## Steps

1. **#32 and #11, the level models.** The `levelModels` key, its default and `settings.mjs
   models`; `modelOf` and the print sites; the runtime pages, the agent files, the `apply.md`
   sentence and the init step. Specs: `settings.spec.mjs` (the key is optional, per runtime and
   validated; `models` records one runtime's member and keeps the other), `dispatch.spec.mjs` (a
   mapped level prints its model in both runtimes, an unmapped level prints none), and the specs of
   the scripts that print their own fields (`quick.spec.mjs`, `scope.spec.mjs`, `land.spec.mjs`,
   `retro-cli.spec.mjs`, `verify.spec.mjs`). Guide: `concepts/capability-levels.md`,
   `concepts/host-files.md`, and the init steps in `getting-started/claude-code.md` and
   `getting-started/codex.md`.
2. **#69, the acceptance list.** `acceptanceItems`, the plan-lint kind `acceptance-list`, the plan
   instruction and the template. Specs: `plan.spec.mjs` (items from bullets, from a numbered list,
   one item from prose; the lint warning for an open task only; `reopen` shows the warning for a
   task without a list). Guide: `cycle/propose.md`.
3. **#69, the acceptance answer.** The `Acceptance` field, the `acceptance.md` skeleton, the
   schema fields, the checks and the finding in `lib/reply.mjs`, the re-review's `test`, and the
   parity injection. Specs: `reply.spec.mjs` (every item answered once; a test file that is
   missing, is no test file or lacks the name is refused; a null makes an important finding in a
   test-first task and a minor one in another; a re-review addresses an acceptance finding only
   with a test), `dispatch.spec.mjs` (the field and the skeleton), `replay-replies.spec.mjs`.
   Guide: `cycle/apply.md`.
4. **#70, the apply fix and its re-review.** `classes` and its checks, the `defect-class.md`
   skeleton, the `Defect classes` field, `missed` and its rendering in `openFindings`, and
   `re-review.md`. Specs: `reply.spec.mjs` (every open finding answered; a `fixed` instance outside
   the commits and a `left` instance in scope are refused; a `left` instance is a concern; an
   `addressed` answer with a missed place is refused), `dispatch.spec.mjs` (the re-review field;
   the next fix sees the missed places). Guide: `cycle/apply.md`.
5. **#70, the verify-`FAIL` round.** The `**Defect class:**` field in `addRoundTask` and the
   `finish` part of `apply.md`. Specs: `plan.spec.mjs` (a task file without the field, without an
   instance, or with an instance outside its Files is refused). Guide: `cycle/apply.md` and
   `cycle/verify.md`.
6. **#70, the review stage.** The `review-fix.schema.json` fields, `fixCommitErrors`,
   `previousBlock`, `ai-fix.md`, `ai-review-round.md`, and the parity injection. Specs:
   `review-state.spec.mjs` (a commit over the finding's file and its instance files is accepted; a
   listed `fixed` instance outside the commit, or a `left` one in a file of the range, is refused),
   `review.spec.mjs` (the next round's input shows the class and the instances),
   `replay-replies.spec.mjs`. Guide: `cycle/review.md`.
7. **#75, the base check.** The fork point, the readers, `not-at-base`, `content-missing`, the
   plan instruction and the template comment, the parity explanations and the lessons row. Specs:
   `plan-symbols.spec.mjs` (a path and a symbol present in the worktree and absent at the fork
   point; the exemptions; a Modify identifier that is missing, named in Interfaces, or produced
   earlier; no content check at `--phase apply`), `plan-symbols-repo.spec.mjs` (a merged foreign
   branch and an untracked file are found). Guide: `cycle/propose.md`, and `cycle/apply.md` for
   the preflight.
8. **The release notes.** `CHANGELOG.md` entries under `## [Unreleased]`, the roadmap row 30 links
   this record, and the `## Result` section of this record.

Every step ends with `npm test` green.

## Result

Built on the branch `fix/30-extra-rounds`. Nothing is released.

### What each defect became

- **#32 and #11, the level models.** `levelModels` in `adf/settings.json` maps each capability
  level to a model, per runtime. `settings.mjs models` reads and records the member of the runtime
  that runs it, and `/adf:init` asks for it. The dispatch scripts print `model` next to the agent
  when the map gives one, and the runtime pages pass it to the dispatch tool. A level with no entry
  runs on the runtime's choice. A settings file that fails its schema refuses the step that reads
  it and writes no input. Commits `ca78778`, `e68d286`, and `74c1c1c` and `53abc99` from the final
  fix wave.
- **#69, the acceptance list.** The plan writes **Behaviour and acceptance** as a list, and
  plan-lint warns (`acceptance-list`) on an open task with no item line. A task review answers each
  item with the test that exercises it or null, and a script checks each named test in the dispatch
  worktree. A null is a finding: `important` in a test-first task, `minor` in another. A re-review
  addresses an acceptance finding only with a test. Commits `6186c4e`, `6b47534`, and `74c1c1c`
  from the final fix wave.
- **#70, the defect class.** A fix of a review's open `F<n>` states its defect class, the search
  and every instance, and a script checks each instance against the fix's commits and the files in
  scope. A `left` instance is a concern. The re-review gets the classes, repeats the search and
  answers `not-addressed` with each place the fix missed; the next fix sees them. The fix task of
  a verify-`FAIL` round carries `**Defect class:**`. A review-stage fix states the class of its
  finding and fixes its instances in its one commit. The final fix wave reads an instance's file
  as git names it at apply too, and gives the defect-class rules only to a fix whose Open findings
  field holds an `F<n>`. Commits `0700998`, `2121c33`, `47cb833`, `c811a49`, `1c38e8a`,
  `53abc99`.
- **#75, the fork point.** The `plan-symbols` gate reads the fork point of the change's base at
  both phases. A path, a `Consumes` symbol or a `Modify:` identifier that is in the worktree but
  not at the fork point, and that the change did not make, is `not-at-base`. At propose, a
  `Modify:` identifier must be in its file (`content-missing`, a warning). The apply preflight's
  refusal says that an untracked file or a local edit is no plan error. Commits `0412614`,
  `baa0a25`, `4656892`, `ca66c0d`.

### Checks run

`npm test` runs the unit tests, `check-lessons`, `check-release` and `check-guide`. All pass, with
the 5 expected skips, after each step and after the final fix wave. Each part of `apply.md` stays
under 16 KB; the `dispatch` part is 16135 bytes, no larger than before the iteration. The diff
against `main` holds no host path, no usage project name and no model name.

### Decided during the build

The plan's rulings that changed or settled the design's text:

- Ruling 2: `quick`, `scope`, `land` and `retro` read the map from the main checkout,
  `dispatch.mjs` from its `--root`; a settings file that fails its schema refuses the step.
- Ruling 3: `settings.mjs models` prints `models: {}` for a runtime with no member, and has no
  `--commit`.
- Ruling 4: the settings refuse `inherit` in the `claude-code` member, since its Agent tool takes
  an alias only.
- Ruling 5: `acceptanceItems` returns `{ items, listed }`; an unindented line after the first item
  continues it; an empty field gives no item, and the reply answers `acceptance: []`.
- Ruling 6: the check reads tests through `readTest`, in the dispatch worktree; a `test.file` that
  is absolute or leaves the worktree is refused. `acceptanceContext` serves the reply and the
  parity replay.
- Ruling 7: an acceptance finding's id follows the reply's own findings; its title is `No test
  exercises acceptance item <n>`, and its file falls back to `plan.md`.
- Ruling 8: a `fixed` instance counts as in the commit when the commit touches its file or a test
  of it, at apply and at the review stage.
- Ruling 9: `classes` answers the open `F<n>` ids only and is required only when there is one; a
  ruled-fix `U<n>` has no class.
- Ruling 10: the re-review's `Defect classes` come from the last valid event of the round's `fix`.
- Ruling 11: the `**Defect class:**` field is the class after the label, then one `- ` item per
  backticked `path:line`.
- Ruling 12: the gate's readers are `baseRead` and `baseGrep`; a `Consumes` symbol with no path
  has no path exemption.
- Ruling 13: `content-missing` reads the identifier heads after a `Modify:` bullet's paths; a
  bullet with several paths passes when any file holds the word.
- Ruling 14: the gate exits 1 only on a finding that is not a warning.
- Ruling 15: the replay gets one rule, for a `not-at-base` refusal, since a `content-missing`
  warning leaves the gate `ok`. A replayed `ai-fix` takes its failure mode as its class. An
  injected clean task review answers each item with `test: null`. The v1 converter adds
  `acceptance: []`.

Rulings 1, 16 and 17 changed nothing in the design: the parameter order of `dispatchAgent`, the
size of the `dispatch` part, and the test helpers.

Rulings made during the build:

- The controller, 2026-12-08: `acceptance-list` is a warning, not an error, so a plan in flight
  is never refused at its next preflight.
- The controller, 2026-12-08: `content-missing` is a warning, since the identifier shape is a
  heuristic.
- R (Task 7): a review-stage fix commit touches its finding's own file or a test of it; the files
  of its fixed instances do not replace it.
- R (Task 8): at apply, a symbol or an identifier is exempt when a worktree file that holds it is
  exempt (the holder-file exemption). The directory rule, a path under a directory the change made
  or a done task names, applies to Files paths only, not to a `Consumes` path.
- The final review: a reply composed under the prompt of an earlier version and recorded after the
  update is refused once for a missing field, and the retry answers it. This is accepted.
- The final review: an instance's file is read as git names it at apply, as at the review stage:
  `./` dropped, a path outside the worktree refused, and existence checked for a `left` instance
  only, so a commit may delete a `fixed` one. A fix with no accepted review of its subject, such
  as a merge resolver, gets no defect-class rules, and a reply of it that carries `classes` is
  refused.

Named, not fixed:

- The parity replay's `addedTest` reads only a new test file. A test-first origin task that adds
  to an existing spec gets `test: null`, an `important` finding and a false replay difference. The
  parity replay is not a release step.
- An untracked or ignored file that a Files bullet other than `Create` names is `not-at-base` at
  both phases.
- `holds()` exempts the directory path of a done task, but not a file under it.
- A change with no base is refused at propose, as at apply.
- A reply composed under the prompt of an earlier version and recorded after the update is refused
  once for a missing `acceptance`, `classes`, or `defectClass` and `instances`. The retry uses the
  new prompt.

Deferred:

- No test pins the old settings file read with no `levelModels`, or a set of another key that does
  not write it. `DEFAULTS.levelModels` is one shared object.
- The `land` and `scope` specs do not assert that the Codex fields are non-empty; the read-or-refuse
  block of the settings is written four times.
- No test of `plan.mjs reopen` with a list field that gives no warning.
- The tests for the extras of the apply fix check; the next fix's classes are not checked against
  the missed places.
- No test covers the replay's `missing` branch; `replay-drive.mjs` records no hint for the injected
  `ai-fix` fields.
- The parity tool `origin-plan-symbols.mjs`, which the suite does not run, builds its fixture
  under the old changes directory, from before iteration 25.
