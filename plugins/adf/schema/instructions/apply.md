<!-- part: start | at step 3, before anything is dispatched: isolation, provisioning, the orchestrator, the execution graph, fan-out and dispatch rounds under the tree guard -->
The procedure `/adf:apply` executes once the change is resolved and its plan is in place. The
command file carries the step order; the orchestrator's rules are stated here in full and the
command points at them. What a dispatched agent is told is stated in full in the prompt
skeletons under `${CLAUDE_PLUGIN_ROOT}/schema/prompts/`, which `dispatch.mjs prompt` fills; this
instruction names them and does not restate them. `<root>` is the change worktree the change was
resolved to, `<change>` its name. Every script below takes `--change <change> --root <root>`
and prints one JSON object; a mechanical step is that call, and you act on its result.

**Apply starts by confirming isolation, never by creating it.**

`preflight.mjs --phase apply` refuses a root that is the main checkout or not the top level of
its worktree, a branch that is unnamed or protected, a change whose plan is missing or whose
tasks are all ticked, a plan naming what the tree does not hold, and a foreign SDD workspace;
it then records the session. Print a refusal verbatim and stop: a blocked change is continued
by `/adf:propose <change>`, never by apply, and a plan finding is corrected in the plan before
anything is dispatched; for a `not-at-base` thing the change did not make, such as an untracked
file or a local edit, commit it on the change branch, merge the base into the change branch, or
remove it instead. Apply never makes the change's branch or worktree.

Do NOT invoke `superpowers:using-git-worktrees`, and ignore the line of
`subagent-driven-development` that sends you to it. The change already has its worktree; the
skill would make a second one at a path the host does not ignore, commit a `.gitignore` edit of
its own, and run a dependency install in it.

**Provision the change worktree once the preflight passes, before anything is dispatched.**

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/workspace.mjs" provision --change <change> --root <root>
```

Every worktree the core makes is provisioned by the `provision` hook of the project's plugins:
this call for the change worktree, and `group-add`, the base check and the test-first proof for
theirs. The script first copies the untracked files the settings' `worktreeCopies` name
(`adf/settings.json`) from the main checkout, then passes the plan's paths and its `**Needs:**` to the hook; it
refuses when a provider changed a tracked path or wrote into the main checkout. With no
provider, nothing is installed and nothing else is made. Show its `report`, which holds each
provider's notes; on `ok: false`, print `error` and stop. It is safe to run again on a resumed
apply. A task that turns out to need a package that is not installed stops and is reported as
separate work: a dependency update is its own change.

The core never disables the host's git hooks: a commit runs them as the developer's would, and
a hook that refuses stops the step with its output.

**One orchestrator: the main session.**

The main session invokes `superpowers:subagent-driven-development` with the Skill tool and runs
it for every task group of the plan. It does not implement a task itself: it dispatches each
task's implementer and reviewers, as the capability-level agents, directly into the worktree of
the task's group. There is no per-group controller agent. Hold the skill to the rulings below,
or the same tests run three times and a merge menu appears that this flow never answers.

A runtime without subagent support uses `superpowers:executing-plans` instead. It brings no
test-first discipline and no review gate: follow the plan's RED and GREEN steps yourself, and
invoke `superpowers:requesting-code-review` after the last task, before the reuse sweep. This
fallback is for a missing capability of the runtime, not for a missing skill.

**The SDD workspace is named by the change, never by the plan's file name.**

The preflight writes `.superpowers/sdd/<change>/progress.md`, the skill's working memory, with
its identity line; the flow writes nothing else there and reads nothing from it. Every plan is
`plan.md`, so the skill's own default directory, `.superpowers/sdd/plan/`, is shared by every
change: a controller once read another change's progress there as its own and skipped completed
work. Call the skill's two scripts only through `sdd.mjs`, which passes the change's own output
path every time:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sdd.mjs" brief --change <change> --task <N> --root <root>
node "${CLAUDE_PLUGIN_ROOT}/scripts/sdd.mjs" package --change <change> --base <ref> --head <ref> --root <root>
```

`brief` before a task's first dispatch; `file` is the output. A non-empty `stray` means a call
wrote to the shared default and the script moved it: report it. The review package is not yours
to cut: `dispatch.mjs prompt` cuts it for every role that reads it (`review`, `re-review`,
`final-review`, `merge-review`, `fix`) when given `--base` and `--head`, reports its `stray` in
`package.stray`, and refuses a range it cannot cut.

**Read the Execution Graph before Task 1, and never recompute it.**

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/plan.mjs" schedule --change <change> --root <root>
```

It numbers the groups by their row in the graph's group table, applies the cap, and returns
`single`, `startNow` and `waiting`; a group keeps its letter in dispatch names. A plan with no
graph section is not dispatched, and a graph running a `strong` pair, or a `medium` pair marked
high-criticality, in one wave is refused: a graph that does is a plan defect, not a schedule.
Both exit 1; have the plan corrected.

**Fan-out within the cap is mandatory.**

The groups in `startNow` run at once in sibling group worktrees, at most 2-3 groups at once;
the rest wait for a slot. Running them one after another is a deliberate departure: record a
`deviation` naming the groups and the reason. No later check gates this; a gate that fires after
the work ran serially reports history rather than preventing it.

For each running group, make its worktree from the change branch's current HEAD:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/workspace.mjs" group-add --change <change> --group <N> --root <root>
```

The script roots the path at the main checkout itself: a relative path from inside the change
worktree once nested a group inside it, where removing the change worktree stranded it, and
provisions the group worktree as it provisions the change worktree; `ok: false` means the
worktree is made but its provisioning refused, and `error` names the command that runs it again
once the cause is fixed. Make group worktrees only here, never by hand. When `single` is true,
a graph naming exactly one wave-1 group runs as one sequential pass in the change worktree,
with no group worktree.

**Dispatch in rounds, under the tree guard.**

A round issues at most one dispatch per running group, all of them in one response, and waits
for every reply, as the dispatch rule under `## Tools` in
`${CLAUDE_PLUGIN_ROOT}/schema/prompts/frame.md` states. Within one worktree the skill's rule holds: one
implementer at a time. Before a round:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/guard.mjs" snapshot --change <change> --dispatch "<name>" [--dispatch "<name>" ...] --root <root>
```

Pass one `--dispatch` per dispatch of the round, its `name` from `dispatch.mjs prompt`; the
script places each dispatch as `dispatch.mjs` does and watches every other checkout. When every
dispatch of the round has returned, and before acting on any reply:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/guard.mjs" compare --change <change> --root <root>
```

`ok` false means a dispatch may have written outside its worktree: into the main checkout, a
worktree of this change, or a file of the round in another worktree. STOP apply and show
`changed`; an entry with `touched` names the files of the round that the move touched. `foreign`
lists the other moves, each with its `reason`: a move in the worktree of another change or of no
change that touches no file of the round (a commit, an uncommitted edit, a branch switch, a
rewind, a removed worktree), commits there that the other change's own records name, and a
fast-forward of a protected branch in the main checkout. They do not stop the round and need no
deviation; name them in the report. Three times an implementer wrote where it was not sent, and
nothing noticed but a refused merge and a crashed server. One snapshot is open at a time, so no
orchestrator write (a tick, a merge) happens inside a round.

<!-- part: dispatch | before the first dispatch: the dispatch commands, fix loops, replies and their results, rulings over the Superpowers defaults, test-first, ticking a task -->
**Every dispatch comes from `dispatch.mjs`.**

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" attempt --change <change> --name "<name>" --root <root>
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" prompt --change <change> --role <role> [--task <N>] [--group <G>] [--round <k>] [--topic <word>] [--question-file <file>] [--base <sha> --head <sha>] --root <root>
```

The flags per role, as single lines:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" prompt --change <change> --role impl --task <N> --root <root>
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" prompt --change <change> --role review --task <N> --question-file <file> --base <sha> --head <sha> --root <root>
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" prompt --change <change> --role fix --task <N> --round <k> --base <sha> --head <sha> --root <root>
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" prompt --change <change> --role merge-review --group <G> --question-file <file> --root <root>
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" prompt --change <change> --role final-review --question-file <file> --root <root>
```

`final-review` reads its range itself, returned as `range`: the apply round's base, else the
change's merge base, to HEAD. Pass `--base` and `--head` only for another range.

`impl` and `review` take `--task` and never `--group`: the task names its group, and the script
places the dispatch in that group's worktree.

`prompt` returns the dispatch's `name`, `agent`, `worktree`, `replyFile` and `prompt`. Dispatch
`agent` with `name` as its short description and `prompt` as its text, both unchanged. The
script reads the task's `**Level:**`, so name the level in the dispatch by passing the agent it
chose; it puts reviews at the integration level or above and merge reviews and the final review
at the architecture level, and a fix loop entering round 2 is re-dispatched one level higher.
Every fix round is a fresh `fix` dispatch, round 1 at the task's level; its `--base` and `--head`
are the range the review that raised the findings read, and its prompt carries that range's
review package and, for a task, the task brief: the implementer's context. The roles are `impl`, `review`,
`re-review` and `fix` with `--task`; `fix` and `re-review` also with `--group`, or alone after
the final review, or with `--subject sweep` for a consolidation, and with `--round` from round 1
on; `merge-review` with `--group`; `final-review`; `sweep` with `--pass 1` and `--pass 2` for the
first sweep's two passes, or with `--round` for a consolidation's re-sweep; `investigate` with a
one-word `--topic`. `--base` and `--head` are
commit ids, the range of the review package.

Name every dispatch in the fixed form. The name is what the metrics read the role, the task and
the round from; the script composes it, and a dispatch under any other name is not counted.

Dispatch every subagent as the agent of its level. The mechanical level takes only work the
flow checks itself: a diff that is reviewed afterwards, a search, an inventory, a move,
formatting. A claim nobody re-checks ("committed", "the suite is green", anything about a live
environment) goes one level up, or the question requires the raw command output instead of an
account of it. Every fabricated report this flow has recorded was such a claim from the cheapest
level. A level's model is the settings' `levelModels` for the runtime, else the runtime's
choice; flow text never names a model or a vendor.

You write only the question, into `--question-file`: for a review, what to look at; for a
merge resolver or a merge review, the conflict list or the context. A `fix` or `re-review` needs
no question once a review of its subject (the task, the group, or the final review) is
recorded: its prompt carries `Open findings`, which the script renders from the recorded results
and the rulings, and with no open finding the prompt is refused. Before that, the question holds
the findings. The skeletons carry every fixed rule an agent follows (`implementer`, `reviewer`, `acceptance`,
`re-review`, `defect-class`, `merge-review`, `test-first`, `test-first-proof`, `sweep`, `re-sweep`, `sweep-dispositions`,
`read-only`, `git`, `reply`), among them the implementer's duty to state the task's Files,
Interfaces and acceptance criteria before the first edit; a question restates none of them. A
continuation sentence is not a prompt: a fresh agent holds none of the prior context, so the
fields carry it. A dispatch is finished when its reply is recorded; the agent is resumed only
for a refused reply's retry and a `provide-context` answer, each dispatched afresh where the
harness cannot resume it. A read-only question about the branch gets no worktree isolation of
its own: it writes nothing. A read-only verdict that does not answer gets a second, wider
read-only dispatch, never the orchestrator opening the files.

**A fix loop's round comes from `dispatch.mjs round`.** When a review, a re-review, a merge
review or the final review returns a load-bearing finding, ask where its loop stands:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" round --change <change> [--task <N> | --group <G>] --root <root>
```

`--task` for a task's loop, `--group` for the loop after a merge review, neither after the final
review. It counts the rounds from the recorded attempts, a round being one `fix` and its scoped
`re-review`, so the count survives a handoff and never rests on memory. `next` is one of:

- `fix`: dispatch `fix`, then `reReview`, the round's two names, with `--round` set to `round`;
- `adjudicate`: a task at the breaker. Rule on each open finding as the skill's breaker does and
  record each as a ruling on the task (below); a load-bearing finding you cannot rule on blocks
  the task's group, or pauses a single-group pass;
- `escalate-to-developer`: a group's loop or the final review's at the breaker. Stop and put
  the open findings to the developer.

`round` also says `adjudicate` or `escalate-to-developer` before the breaker, with
`blockedFix` and `reason`, when the running round's `fix` returned `BLOCKED` with no commit: a
finding that needs no code change has nothing to re-review, and every further round would be the
same. Rule on it as at the breaker, `accepted` or `dismissed` with the evidence as the decision.
Without that condition, adjudication waits for the breaker.

**The reply is a file of its role's shape; a script computes its result.**

The prompt names the reply file, an absolute path into the change worktree, never a group
worktree, which is removed after its merge and takes its files along. A reply file is never
overwritten: the script takes `-2`, `-3` when the name is taken. This replaces the report
formats of the Superpowers prompts for these roles; the plugin's files are never edited. One call
checks a reply and records it:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" reply --change <change> --name "<name>" --file <replyFile> [--resume no] --root <root>
```

It reads the role from the name, checks the reply against the role's schema under
`${CLAUDE_PLUGIN_ROOT}/schema/` and against git, the test-run records and the loop state, and
records a `valid` or `invalid` event of the name in `.superpowers/sdd/<change>/attempts.jsonl`.
For a valid reply it returns `result`, computed by the script; act on that result, never on the
reply file, and record no reply a second time through another call. Route on `next`:

- `proceed`: the reply is accepted. Route on `result` by role:
  - `impl`, `fix`: `result.status` is `DONE`, `DONE_WITH_CONCERNS`, `BLOCKED` or `NEEDS_CONTEXT`,
    and `result.next` what follows: `review` (after an `impl`) or `re-review` (after a `fix`),
    over `result.range`, the review package's base and head; `read-concerns`, read
    `result.concerns` first, each marked `agent` or `script` (a file outside the task's
    `**Files:**`, no covering run that printed a count line); `provide-context`, answer
    `result.blocker` and resume the agent, or, where the harness cannot resume it, dispatch the
    prompt afresh with the answer in its question; `blocked`, assess `result.blocker` as the skill's
    BLOCKED handling does. `result.commits` and `result.tests` are read from git and from the
    test-run records, not from the reply.
  - `review`, `final-review`, `merge-review`: `result.spec` (`pass` or `fail`), `result.quality`
    (`approved` or `needs-fixes`) and `result.result`: `clean`; `fix`, the ids in `result.open`
    go to the fix loop; `rule`, rule on each id of `result.toRule` and each item of
    `result.unverifiable` first. `result.deferred` are the minor quality findings, kept for the
    final review.
  - `re-review`: `result.addressed`, `result.open` and `result.result`, as for a review; a
    consolidation's also `result.notConsolidated`, the sweep findings it found not consolidated.
  - `sweep`: `result.verdict` (`CLEAN` or `FINDINGS`), `result.findings` and `result.dropped`,
    the findings a `DUP` marker accepts; `debt`, the debt records its `dispositions` became, once
    per requirement over both passes; a re-sweep's `reSweep`, its round's ledger record.
  - `investigate`: the script checks the shape only; the reply's `answer` is yours to read.
- `retry`: the reply is refused, the first time, and goes back once, to the same agent, resumed,
  with `errors` (`mode: resume`); where the harness cannot resume it, pass `--resume no` and
  dispatch the prompt afresh with the errors as its question (`mode: fresh`).
- `stop`: the second refusal of the name. The dispatch is `BLOCKED`: it produced no result, and
  nothing it reported is recorded.

A dispatch stopped on the limit stays stopped; the `stop` of `attempt` and `reply` carries the
reset command below in `reset`. When the cause was the environment, a permission denial or a
missing tool, and the environment is now fixed, ask the developer whether to reset its
attempts, and show the reset's preview:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" reset --change <change> --name "<name>" --reason "<the developer's reason>" --root <root>
```

On their yes, run the same command with `--yes <plan>`, the preview's plan id, and resume from
the name's `attempt`. Never reset without the developer's answer. The reset writes an
`attempt-reset` ledger record; the earlier attempts stay in the log and in the metrics, and only
the limit counts from the reset. The review stage and verify restart their own counts and take
no reset.

A missing reply file is a refusal: a reply that is prose and no file is one. Record an attempt
before every dispatch and every retry; `round` counts the rounds from those records. Only refused
replies in a row use up the limit: the `next` of `attempt` follows the refusals since the name's
last valid reply, so a re-dispatch that answers a `NEEDS_CONTEXT` is a `dispatch` again. To show a
reply to the developer, at an escalation or with the sweep's findings, render it rather than
retelling it:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/reply.mjs" render --file <replyFile> --name "<name>" --change <change> --root <root>
```

**Rulings over the Superpowers defaults.** Inside an apply run these override the skills that
load beside `subagent-driven-development`:

- **The test-run record is the evidence.** The implementer runs its covering tests through
  `suite.mjs covering`, which records each run in the dispatch's worktree; an `impl` or `fix`
  result with `tests.result` `pass` comes from the last such record, and it is the evidence that
  the task's tests pass. You do not re-run them, and the independent re-checks of
  `superpowers:verification-before-completion` and `superpowers:dispatching-parallel-agents` do
  not apply to it. A done reply with no passing run is refused by the script.
- **The controller reads the computed result.** The skill's decision points map onto the result
  of `dispatch.mjs reply`: its implementer statuses are `result.status`; "spec ✅ and quality
  approved" is `result.spec` `pass` with `result.quality` `approved`, and a result carries both
  verdicts; its ⚠️ items are `result.unverifiable`; a finding that conflicts with the plan text
  is in `result.toRule`; its Minor findings are `result.deferred`, which the script keeps in
  `.superpowers/sdd/<change>/deferred.json` and gives to the final review's prompt, in place of
  the skill's ledger line; ADDRESSED and NOT ADDRESSED are a re-review's `previous[].status`,
  summed up in `result.addressed` and `result.open`. The review package's BASE is
  `result.range.base`, so no BASE is recorded before a dispatch.
- **A ruling settles one item of a loop.** Rule on an item of `toRule` or `unverifiable`, or on
  an open finding when `round` says `adjudicate`, and record it:

  ```bash
  node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" ruling --change <change> --subject <T<n>|G|final|sweep> --finding <F<n>|U<n>|S<n>> --as accepted|dismissed|fix --decision "<what and why>" --root <root>
  ```

  `accepted` and `dismissed` close the item; `fix` sends it into the fix loop, whose next prompt
  lists it among the open findings, a `U<n>` with its check. The last ruling of an id wins.
- **Per task, the covering tests; once, the whole suite.** The whole suite runs once, at the end.
- **One task, one commit,** also when the skill batches small same-shape tasks into one
  dispatch. A verification-only task, whose Commit step in `plan.md` says none, commits
  nothing: its done `impl` reply names no commit, its `result.range` is null, and its review
  reads the covering run with no review package.
- **Stop at `finishing-a-development-branch`.** When the skill reaches its finish step, control
  returns to apply. Do not invoke `superpowers:finishing-a-development-branch`: its suite run,
  merge menu and branch options are covered by apply's whole-suite run and by archive, which
  owns the merge request.

**Test-first only where the task says so.** The skill's implementer writes a failing test
first only "if task says to". Before Task 1, say which tasks are test-driven: `testFirst` of
`apply-status.mjs`, the plan's tasks carrying both a RED and a GREEN step. A task that should be (a behaviour change whose
failing test can be written before the code) and is not listed is corrected in the plan text
before it is dispatched. Pass `--base` and `--head` to the `review` prompt of a test-first task
so it names the task's commit. When the settings' `testFirstShares` is a list, the
`prompt` call runs the test-first proof itself, before the review: the commit and the test
command from the task's accepted `impl` result, the shared paths from that list. The prompt
carries the proof's result, and `dispatch.mjs reply` adds the `critical` finding of category
`tests` to the review's result when the proof is false and the commit passes. Without the section,
the reviewer runs the proof.

The per-task code review and the final whole-branch review come with
`subagent-driven-development`; do not invoke them by hand. The final whole-branch review runs at
the architecture level once every group is merged: it catches defects between tasks that no task
review saw. It runs once per apply round, below: in a round, over the round's range.

**Tick a task when its last dispatch returns.**

A task is complete when its review loop is clean: its last accepted review or re-review left
nothing open, and every plan-mandated or unverifiable item is ruled, or a ruling closes each item
left, as at the breaker. Then, after the round's guard compare:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/tasks.mjs" tick --plan-task <N> --change <change> --root <root> --commit
```

It refuses a task whose loop is not clean, naming the items left: fix them, or rule on them.
It ticks the `tasks.md` item the plan task's back-reference names and commits it, with
`plan.md` when it changed. No agent edits a checkbox by hand. Ticks land in the change worktree,
never a group's, so two groups never conflict over `tasks.md`, and committing at once leaves the
change worktree clean for the next merge.

<!-- part: final-only | before the first dispatch, in review mode final-only: the dispatches the mode refuses, the tick on the impl result, the merge with no review, the final review over every task -->
**Review mode final-only: no task review and no merge review.**

This change's record says `final-only`, the `reviewMode` that `preflight` returned: it is read
once, at the change's first apply. For this mode, this part replaces the dispatch part's review
loop and tick rule, the ruling that brings the per-task code review with
`subagent-driven-development`, and the groups part's merge review.

The scripts refuse `T<n> review`, `T<n> re-review`, `T<n> fix`, `merge-review <G>`,
`fix <G> r<k>` and `re-review <G>` by name, in `plan`, `prompt`, `attempt`, `reply`, `round`,
`reply.mjs check` and the guard's snapshot. These run: `T<n> impl`, the merge resolver `fix <G>`, `final-review`,
`fix r<k>`, `re-review r<k>`, the sweep and its consolidation, and `investigate`.

An `impl` result routes on `result.next`: `tick` in place of `review`; `read-concerns`,
`provide-context` and `blocked` as the dispatch part says.

**The tick in final-only.** Tick a task once its `impl` result says `tick` or `read-concerns`,
after the round's guard compare:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/tasks.mjs" tick --plan-task <N> --change <change> --root <root> --commit
```

The script reads the task's last accepted `impl` result: it ticks on `DONE` or
`DONE_WITH_CONCERNS` with a passing covering run, and refuses any other result. For a
`read-concerns` result, read the concerns first, then tick: the final review reads them too. For
a test-first task, when the settings' `testFirstShares` is a list, the tick runs the test-first
proof and returns it as `proof`. A false proof does not refuse the tick; the final review gets
it.

**The merge in final-only.** `group-merge` says `mergeReview` `skip` for every group: run
`group-finish` at once. A conflict still goes to the resolver `fix <G>`, as the groups part
says. Once it committed, run `group-merge` again, as in `per-task`. No `re-review <G>` follows:
the scripts refuse it.

**The final review in final-only.** When every group is merged and every task ticked, dispatch
`final-review` with the two commands of the finish part. Its prompt adds every task of the plan,
or of the apply round, with its Files and acceptance items, the implementers' concerns and the
test-first proofs. Its skeletons `final-only` and `final-test-first` carry what the reviewer does.
The acceptance findings of its reply and the proof findings enter its loop. Its fix loop is
`dispatch.mjs round` with neither flag: `fix r<k>`, then `re-review r<k>`, and each fix states the
defect class of each finding. After five rounds, `round` says `escalate-to-developer`. As in
`per-task`, apply is not complete until `apply-status.mjs` reports `final` clean.

<!-- part: groups | when a group's tasks are complete: work added during apply, a delta edited after propose, a bench pass, merging and pushing a group, wave 2 and a blocked group -->
**Work added during apply is recorded against the plan.**

Every fix (a task's fix round, a merge fix, the final-review fix, the sweep's consolidation) is
followed by its scoped `re-review`, and that is where the files it added are found: the `prompt`
call of a `re-review` given the fix's range as `--base` and `--head` also returns `unplanned`,
each file the range touched that no task names, with its `owner`, the task itself in a task's
round. For each file it lists, give the reason:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/plan.mjs" added --change <change> --path <path> --why "<why>" [--task <N>] --root <root> [--commit]
```

It writes the dated "Added during apply" bullet into the owning task's Files block, the owner
`unplanned` proposed unless `--task` names another; with no owner, `--task` names one. Verify
reads only a backticked path. It compares the branch with the plan's file blocks: without the
line, a correct apply fails there. The next tick commits the plan; with no tick left, pass
`--commit` on the last `added` call, which commits `plan.md` alone.

**A delta block edited after propose takes a new base snapshot.** Run `specs.mjs base` after
the edit and commit `specs-base.json` with it; verify's `specs-base` check states why:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/specs.mjs" base --change <change> --root <root>
```

**A bench pass is ticked on its evidence.** A verification-only task whose check no agent can
run, such as the developer's bench pass, has no implementer and no review. Ask the developer to
run it, record what they report in a file in the change directory, such as
`adf/changes/<change>/bench-pass.md`, and tick the task on that file:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/tasks.mjs" tick --plan-task <N> --evidence <file> --change <change> --root <root> --commit
```

The script refuses a task whose Commit step does not say none, and an evidence file that is
missing, empty or outside the change directory; `--commit` commits the file with the tick. No
deviation and no tick by hand.

**Merge a group as soon as every task of it is complete.**

From the change worktree, never a group's:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/workspace.mjs" group-merge --change <change> --group <N> --root <root>
```

- `merged` true: the merge is made. Route on `mergeReview`; its `reason` says why.
  - `required`: the merge is not done yet; `package` is the merge-review package.
  - `skip`: the merge needs no review; run `group-finish` now. A group of one task whose review
    loop is clean, with no resolver, skips it. So does a group whose tasks committed nothing, a
    bench pass for example: `empty` is true and the merge is an empty merge commit.
- `merged` false: `conflicts` lists the files and the merge is left in progress. Dispatch a
  scoped resolver, `fix` with `--group`, with the conflict list and both groups' tasks in the
  question. Any conflict goes to it, not only mechanical hunks. It completes the merge commit;
  then run `group-merge` again, in both review modes, and route on its result. In `per-task`,
  the merge review is then required.

When `mergeReview` is `required`, the merge is done only when a scoped `merge-review` with
`--group` over that package leaves the group's loop clean. A load-bearing finding is fixed
forward in the change branch, one `fix` and one scoped `re-review` per round, both with
`--group` and `--round`, the mechanism of a task's own fix loop; the merge is never reverted,
since a rollback discards the other groups' merged work. At the breaker, `round --group` says
`escalate-to-developer`. Then:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/workspace.mjs" group-finish --change <change> --group <N> --root <root>
```

It removes the group's worktree and branch and pushes the change branch through the forge role.
It refuses a required merge review whose loop is not clean, and a merge review that ran whose
loop is not clean, whatever `mergeReview` said.
**Push after each group merge, from the change worktree.** A push from a group worktree pushes
the group branch instead. A single-group pass pushes once its last task is ticked:
`forge.mjs push --change <change> --root <root>`. The push is a backup and a progress signal:
the draft merge request gates nothing, so nobody waits on it or reacts to it. Read `push.state`:
`none` means no forge plugin is enabled and nothing is pushed, which is not an error; `degraded`
is reported with its `hint` and apply continues; `refused` is reported as it is.

**Wave 2, and a blocked group.**

After each merge, `apply-status.mjs --change <change> --root <root>` names the groups to start
now, `startable`. A wave-2 group starts once every wave-1 group it depends on, by the graph's
stated dependency or by the coupling that kept it out of wave 1, is merged and its merge review,
when required, passed; it then runs like a wave-1 group, from the change branch's new HEAD,
under the same cap. Nothing depends on a wave-2 group: there is no wave 3.

A group whose fix loop reaches the round-5 breaker with a load-bearing finding stays `BLOCKED`:
keep its worktree, do not merge its branch, and report it. Whether it is blocked, and why, is
your judgement; the record is the script's:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/apply-status.mjs" handoff --change <change> --next "<dispatch>" --block <G> --reason "<why>" --root <root>
```

It writes a `handoff` with the reason, whose merged groups, remaining items and
blocked groups come from the state, so the group stays blocked in every later handoff until it
is merged. Every independent group, running or queued,
continues and merges. Only the wave-2 groups that depend on it wait. Apply concludes only when
every group worktree is merged and removed; a blocked group pauses apply, with its worktree
kept for the developer.

<!-- part: finish | when every group is merged, and at the start of an apply round after a verify FAIL: the final review's command, the reuse sweep, the DUP grammar, the apply round, the whole suite, worktree preparation -->
**The code reuse sweep: two passes per apply round, over the merged branch.** An apply round,
below, runs them once more, over the round's diff.

When every group is merged and every task ticked, dispatch the final review with exactly these
two commands, the attempt first; its question file says what to look at across the whole
branch, and the script reads the range:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" attempt --change <change> --name "final-review" --root <root>
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" prompt --change <change> --role final-review --question-file <file> --root <root>
```

`apply-status.mjs` reports the final review's loop as `final`, and apply is not complete until it
is clean, in both review modes.

Once the final review's fixes are in, issue the two sweep dispatches `sweep p1` and `sweep p2` in parallel, their prompts alike but for the
name and the reply file, once per apply round, before the whole-suite run; a consolidation's re-sweep is a dispatch of its own, below.
One sweep misses duplicates a second one finds, so the two passes are read as one sweep: their
findings are joined, a finding of `sweep p2` that names the same files and overlapping lines as
one of `sweep p1` is that finding, and both passes must have run on one HEAD. Never per group: a duplicate
introduced by two groups is invisible to either group's own sweep, and that is the case most
worth catching. It is not a phase: no artifact, no verify check, no command. `dispatch.mjs`
puts it at the integration level: a cheap dispatch answers `CLEAN` almost always, which leaves
the gate green forever and indistinguishable from a working one. Its prompt carries the base,
the range and, when a delta spec carries `REMOVED` or `RENAMED`, the second question on each
requirement's `**Code Disposition:**`, all read by `sweep.mjs inputs`. It holds no write access
and no fix authority, and dispatches no agent; its tree access widens no other reviewer's
scope.

Each pass's reply is recorded like every other, with `dispatch.mjs reply`, which records every location
relative to the repository root (an absolute one under it is made relative, one outside it
refuses the reply), drops every finding whose introduced location carries a `DUP` marker
naming that existing location, computes the verdict from what is left, and records the HEAD
the sweep ran on. A sweep with no accepted reply after its retry is no verdict, never `CLEAN`. The same call writes each entry of an accepted
reply's `dispositions` as a `debt` carrying the sweep's answer as its reason, listed in its
output as `debt`, once per requirement: the second pass's answer on a recorded requirement is
skipped; it never blocks apply. `apply-status.mjs` reports `sweep.ran` once both passes are
recorded, and the first consolidation waits for both.

**A sweep finding naming both locations blocks apply from concluding.** It is the only
maintainability finding that blocks; every other stays advisory. `apply-status.mjs` lists the
open ones as `sweep.open`, each `S<n>` by its first report (in apply round k, `R<k>-S<n>`), `sweep p1`'s before `sweep p2`'s,
and reports `complete` false while one is open; a later report at shifted lines keeps the id.
Resolution is one of two things: consolidate on the existing code, or the developer dismisses
the finding. A consolidation clears it when a later sweep no longer reports it and its
introduced file changed between the sweep that last reported it and that later one, unless the
round's re-review listed it in `notConsolidated`, or an accepted debt record of `dup.mjs mark`
names the pair: that finding was dismissed. Re-running
the sweep does not clear it: a second `CLEAN` on an unchanged branch would launder the first
finding.

The consolidation is reviewed work, not an untasked edit, done in rounds. Open a round:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep.mjs" consolidate --change <change> --reason "<why consolidate, not dismiss>" --root <root>
```

It writes the round's `consolidation` ledger record, over every open sweep finding and every
open finding of the consolidation's own review loop, and returns the round's three names. Then
dispatch them in turn, each through `dispatch.mjs` with `--subject sweep --round <round>` for
the first two and `--round <round>` for the third: `fix sweep r<k>`, whose prompt carries the
open findings and their files as its scope, so it needs no question; `re-review sweep r<k>`
over the fix's range, whose files get "Added during apply" lines as every fix's do; and the
re-sweep `sweep r<k>`, over the consolidation's diff alone (from the HEAD the last sweep before
the round ran on), whose prompt carries the round's open sweep findings for it to report again
where they still stand, with no dispositions question, and whose accepted reply writes the
round's `re-sweep` ledger record of what it cleared and what stays open. A finding the re-review reports is the next round's, with
whatever the re-sweep left open; a call before the round's re-sweep is accepted returns the
round in flight. After the last round the script refuses, and the open findings go to the
developer. Neither the sweep nor apply
dismisses a finding. A finding you believe is a false positive goes to the developer with the
reasoning; silence is not approval, because an automatic dismissal is indistinguishable from a
missed finding. On the developer's dismissal:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dup.mjs" mark --change <change> --finding <the sweep's reply file> --id S<n> --reason "<the developer's reason>" --root <root> --commit
```

It reads the introduced location, `existing` and `why` from the reply, so the finding's prose
never passes through the shell; `--file`, `--line`, `--existing` and `--why` in place of
`--finding` and `--id` give them by hand.

It places the `DUP` marker on the introduced location, records the accepted debt, which
archive resolves as `accepted`, and commits the marked file alone. The marker stops a
later sweep re-reporting an acceptance already made; the debt record stops the acceptance being
forgotten. A format with no comment syntax is refused before anything is written: consolidate
instead, or record the developer's dismissal as a ruling on the sweep, `ledger.mjs ruling
--subject sweep --finding S<n> --as dismissed`, with the acceptance as a debt record
(`ledger.mjs debt ... --accepted`); a later sweep may report the pair again.

**The `DUP` marker grammar.** This instruction owns it; the review stage reads it from here, and
`lib/dup.mjs` writes it. The marker is one comment, in the file's own comment syntax, on the
line directly above the introduced location, or on its first line when the whole file is the
duplicate. Its text is:

```text
ADF DUP <existing> -- <reason>
```

`<existing>` is the finding's `existing` value, relative to the repository root; `<reason>` is
the developer's, in one line. For example `// ADF DUP src/a.ts:12 -- the wire format differs`
or `# ADF DUP config/base.yaml:4 -- kept per environment`.

**An apply round after a verify FAIL.** Round 0 is the apply above. When verify's record says
`Verdict: FAIL` and the code must change, preflight refuses apply with every task ticked and names
the round. Write the fix task's text below its back-reference (Files, Interfaces, Level,
Behaviour and acceptance, the steps, test-first where the plan format asks) into a file. The text
carries `**Defect class:**`: one sentence of the rule the failing check found broken, then one item
per instance, each a backticked `path:line` that the task's Files cover. `reopen` refuses a task
without the field, without an instance or with an instance outside its Files. Then:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/plan.mjs" reopen --change <change> --title "<the fix>" --task-file <file> --root <root>
```

It refuses unless `verify.md` is committed with its last `Verdict:` line `FAIL`; a `PASS WITH
WARNINGS` record opens no round: its warnings are for the developer to read, and the review comes next. It appends the item to
`tasks.md` under the round's own group, the task to `plan.md` with its back-reference, and the
task to the round's own wave-1 row of the Execution Graph; it refuses a task that adds a plan-lint
error, commits both files, and writes the `apply-round` ledger record: the round, the failing
checks, the task, the base (the HEAD it opened on) and the groups it froze. Another task for the
same `FAIL` record joins the round; a later `FAIL` record opens the next. Never edit `tasks.md`
or `plan.md` by hand for a round.

The groups merged before the round are frozen base: `plan.mjs lint`, `graph` and `schedule`,
`apply-status.mjs`, `dispatch.mjs` and `guard.mjs` count them merged; the plan commands pair them
with no group and give them no wave. So the round's group is wave 1 and, alone, runs in the
change worktree: its dispatches and the tree guard's targets are the change worktree too. Then
apply runs as above for the round's tasks: their reviews, the final whole-branch review over the
round's range (`base` to HEAD, `apply-status.mjs` `round.base`), the reuse sweep's two passes
over the same range
against the whole tree (`sweep.mjs inputs` reads it), the whole suite. The final review, the sweep, their fix
loops and the consolidation keep their names; their attempts, findings, ids, rulings and rounds
count from the round's start, so each starts anew. Then run verify again.

**The whole suite, once, at the end.**

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/suite.mjs" run --change <change> --root <root> --base-check --record --commit
```

**Wait for the run by script.** Run it in the foreground, one Bash call with the maximum
timeout, 600000 ms, when it fits in 10 minutes. Otherwise run it in the background, then wait:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/suite.mjs" wait --change <change> --root <root>
```

It returns the run's result once its marker says done; exit 3, `state` `running`, means call it
again. Never schedule a wakeup (`ScheduleWakeup`, `CronCreate`), in any session of the flow: a
pending wakeup keeps a headless session alive after its work is done. The report refuses until
the recorded run's marker is done.

It runs the `wholeSuiteCommand` of the project's settings, `adf/settings.json`,
uncached, with `<root>` as the working directory, its output to a file, never to your context.
When the settings have a `freshRunProof` line, a run whose output lacks it fails: it may be
cached.
It is the whole suite, not the parts this change touched: this is the only point where a
cross-group regression shows, since two groups green in isolation can merge red. A failure
blocks unless it also fails on the change's base. `--base-check` checks that in a throwaway
worktree of the base, never by stashing, after the main run and, when the settings have a
`failedTestsCommand`, on the failed tests alone, made as `workspace.mjs base-check-add --change <change>
--root <root>` makes it and removed, never forced; `preExisting` failures are named as separate
work and do not block, `newFailures` pause apply like any other implementation issue, and a
base that cannot run the command blocks until the developer rules. When the runner's names
cannot be parsed and the two failure sets only partly overlap, `comparison` says so: judge it
from the output files, and say how. `--commit` commits the record and pushes the change branch
once, as `group-finish` does; read its `push.state` as there.

`status` `not-run` means the settings hold no command. Nothing ran, so nothing is written,
committed or pushed: there is no record, and `remedy` names the `set` call. Find a command in the
project's own files (its package manifest's scripts, a build file, its continuous-integration
configuration), propose it to the developer, and on their confirmation record it and run again:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/suite.mjs" set --command "<command>" --root <root> --commit
```

On a decline, run nothing and report that the whole suite was not run; never a silent pass.
Verify then finds no record and runs the suite itself, which is `not-run` until the developer
rules. The commit `set` makes writes the settings on the change branch; verify's
`out-of-plan` check exempts the settings in a commit with that message, and nothing else.

`status` `environment-broken` means the base measured its environment, not its code:
`environment.reason` says whether it failed at scale with one environment error, or a package's
suite ran on neither side. Run the worktree preparation once, then the suite again:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/prepare.mjs" run --worktree <root> --root <root> --force
```

Still `environment-broken`: stop and give the developer two options. (a) They fix the
environment, and you run the suite again. (b) They rule the suite not measured, which verify
reads as not run, never as a pass:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" ruling --change <change> --check test-record --reason "suite not measured: <their reason>" --root <root>
```

Never record such a run as `pre-existing`.

**Worktree preparation is the scripts' job.** The settings' `worktreePreparation`
lists the builds a fresh worktree lacks. The scripts run them: at provisioning, before each
covering and whole-suite run when their inputs changed, and after a group merge
(`group-merge` reports it as `prepare`; a failed step there goes to the developer). No agent
runs those builds itself, the orchestrator included; a missing build is a missing step of the
recipe, for the developer to add with `prepare.mjs add`.

`--record` writes `adf/changes/<change>/.apply-test-record.md`, whose `**Commit:**` line
verify reads, and `--commit` commits that file alone. Run it as apply's final commit, after
every tick and any documentation commit: verify reads the commits after this record, and a
record written earlier leaves work it does not cover.

<!-- part: records | with start, before anything is dispatched: the execution ledger, the handoff, a failed skill invocation -->
**The execution ledger records what only the executing agent knows.**

Write it only through `ledger.mjs <kind> --change <change> --root <root>`, never by editing the
file; the script refuses a malformed record with the reason. It lives in the change worktree
whatever worktree the writer works in.

- `deviation --rule <rule> --reason <why> [--task <n>]` for every deliberate departure from an
  apply rule: a named wave not fanned out, a task meeting the split rule and not split, a
  question needing several files answered without delegating. A rule correctly judged
  inapplicable is not a deviation.
- `debt --what <compromise> --reason <why> [--task <n>] [--accepted <reason>]` for every code
  compromise; archive refuses to leave one unresolved.
- `ruling --subject <subject> --finding <id> --as accepted|dismissed|fix --decision <what and
  why>` for every adjudication of a review loop's or the sweep's item, as stated above.
- a `handoff` when a group is blocked, written by `apply-status.mjs handoff --block`; the
  `groups` part gives the command and says when.

Dispatches, tokens, models, effort and timings are not recorded: the transcripts hold them, and
the transcript outranks the ledger on any number. Record entries at a group boundary, not one
turn per event: every orchestrator turn re-reads its whole context.

**If a skill invocation fails, STOP.**

Report which skill is missing and print the `install` command the Superpowers gate gives. Never
do a missing skill's work by hand: the execution discipline (test-first, subagent review,
worktree isolation) is why this flow exists, and substituting yourself for it produces a change
that looks reviewed and is not. This rule governs a missing skill only; the fallback for a
runtime without subagents stays as stated above.

When apply concludes, the next phases are verify, until no blocking issue remains, and then
review; archive refuses a change without its review record. The memory ingest happens at
archive, not here.
