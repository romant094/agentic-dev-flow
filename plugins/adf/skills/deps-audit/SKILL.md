---
name: deps-audit
description: Audit the project's dependencies for known vulnerabilities and fix them - scan the lock file, update in batches until the gate is clean, ask the developer about the rest, one merge request. Triggers on "audit dependencies", "dependency vulnerabilities", "npm audit", "fix vulnerable packages". Triggers may be phrased in any language.
argument-hint: <change name or nothing>
effort: medium
---
In a runtime that does not substitute them: `${CLAUDE_PLUGIN_ROOT}` is the directory two levels above this file's directory, and `$ARGUMENTS` is the text the developer wrote after this skill's name. Outside Claude Code, read `${CLAUDE_PLUGIN_ROOT}/schema/runtimes/<runtime>.md` first: it maps this text's dispatches and questions to your tools.

Run a dependency audit: find the known vulnerabilities in the lock file, fix what scripts can fix,
rule with the developer on the rest, and end in one merge request. A dependency audit is a change
of the `deps` schema. Its one file is `adf/changes/<name>/deps.md`. Its records are JSON files
under `adf/changes/<name>/deps/`, and a script writes each one. The logs under
`adf/changes/<name>/deps/logs/` are not committed. The gate, the loop and the rulings are
described in `docs/guide/cycle/deps-audit.md`. The rules of the review are in
`${CLAUDE_PLUGIN_ROOT}/schema/instructions/review.md`, and the rules of the end in
`${CLAUDE_PLUGIN_ROOT}/schema/instructions/archive.md`. Read each before the step that uses it.

Run every script call below as one plain command per Bash call, and read its JSON from the
output: the rules for tools are stated in full under `## Tools` in
`${CLAUDE_PLUGIN_ROOT}/schema/prompts/frame.md`, and they bind this session too.

Each step below is one script call, or a dispatch whose prompt one script call writes. What is
yours: `deps.md`, the code edits of a ruling, the judgement on each result and the talk with the
developer. Show every `report` a script returns as it is. A script returns `ok: false` with a
`refusal`, an `errors` list or a `report`: show it. This session runs no package manager
install: only `deps.mjs` installs. After `deps.mjs isolate`, this session runs `workspace.mjs
provision` no more for the change.

**Input:** `$ARGUMENTS` is the name of a dependency audit in flight, or nothing.

1. **Check.** From the main checkout:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" check --root <main>
   ```

   - `refusal`: show it, and stop.
   - `unpushed: true`: the integration branch holds commits that its remote does not. It matters
     only for a new change, which forks from the remote: step 3 settles it.
   - `ask` and `missing`: a commit refuses the main checkout, so the settings are recorded in the
     change's worktree after its provision: step 3 asks for them.
   - `expired`: show each entry. Its finding is back in the gate.

2. **Resume or name.** Run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/changes.mjs" find --root <main>
   ```

   For a kebab-case name, run `archive.mjs state --change <name> --root <main>`. A step
   whose state is not `pending` means the end is under way: resume at step 11. Its root is the
   root that `find` lists for the change. With no such root, the root is the main checkout.

   Otherwise, a name that `find` lists is a change in flight; `<root>` is its root. Run
   `changes.mjs status --change <name> --root <root>`. A `schemaName` other than `deps` is
   another cycle: say so, name its next command, and stop. For a `deps` change, run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" status --change <name> --root <root>
   ```

   Resume at the step that `step` names. `round` is the round for the loop call, and
   `scanRound` is the round for the next `scan`:

   | `step` | Resume at |
   |---|---|
   | `isolate` | step 3, at the provision, the settings and the isolation |
   | `baseline` | step 4 when `deps` is not `done` in `changes.mjs status`, else step 5 |
   | `scan` | step 6, at `scan --round <scanRound>`; when `scanRound` is not `round`, run `converge --round <round>` next |
   | `plan`, `apply`, `converge` | step 6, at that call, for `round` |
   | `residual` | step 7 |
   | `decide` | step 8 |
   | `staged` | step 9, at the code edits of the staged update, then `apply --rulings` |
   | `rulings` | step 9, at `apply --rulings` |
   | `rescan` | step 9, at the scan, for `scanRound` |
   | `review` | step 10; step 11 when `adf/changes/<name>/review.md` is committed and `review.mjs check --file <it>` gives `verdict` `PASS` |

   At any other step, the provision has run: first run `deps.mjs check --root <root>`, and record
   what it lists under `ask` and `missing` as step 3 states. On a resume at step 5 or later, run the
   `forge.mjs open` call of step 4 first: it reuses an open merge request. Before you go on at a
   resume point, record its phase as the step states it, with `ledger.mjs session --change <name>
   --phase <phase> --root <root>`.

   A name that neither call lists is a new change. Without a name, name it
   `deps-audit-<YYYYMMDD>` in local time. Say the name.

3. **Make the change.** From the main checkout:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/preflight.mjs" --phase propose --change <name> --root <main>
   ```

   If `ok` is false, show `refusal` and create nothing. If `workspace.exists`, the change is in
   flight: run `deps.mjs status` as in step 2, and resume there. A new change gets its branch, as
   quick step 5 does: `workspace.mjs suggest --change <name> --type fix --root <main>`, one question
   for the base (`bases`) and the branch name (`branch`), and an explicit answer. When `check` gave
   `unpushed: true`, show its `report` first, and ask the developer to push the integration branch.
   After a push, run `check --root <main>` again. Without a push, offer only the base `current`, and
   only when `bases` holds it. Else stop, and say why: the change would fork without those commits.
   Then:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/propose.mjs" create --change <name> --branch <branch> --base <integration|current> --schema deps --root <main>
   ```

   If it refuses, show `refusal` or `error` and stop. `root` is the worktree. Every later step
   passes `--change <name> --root <root>`, and runs git with `git -C <root>`. Say: "Working on
   `<branch>` in `<root>`, base `<base>`." Then provision the worktree. Run the provision only here,
   as the pair with `isolate`: step 3 is the only place that runs it. Show its `report`:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/workspace.mjs" provision --change <name> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" check --root <root>
   ```

   Record the settings in the worktree, where each commit goes to the change's branch:
   - `ask`: ask its `question` with its `options`, and record the answer:

     ```bash
     node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" settings --set '{"packageManager":"<manager>"}' --commit --root <root>
     ```

   - `missing`: each item holds a `key` and a `proposal`. Ask for each one, with the `proposal`
     as the default; with a `proposal` of `null`, ask the developer for the value. Record each
     answer with its call:

     ```bash
     node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --key wholeSuiteCommand --value '"<command>"' --commit --root <root>
     node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" settings --set '{"buildCommand":"<command>"}' --commit --root <root>
     node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" settings --debt-root <path> --commit --root <root>
     ```

     The first call is for `wholeSuiteCommand`, the second for `deps.buildCommand` and the last
     for `debt.root`, the directory of the debt store. With no answer for a command, stop.

   Run `check --root <root>` again until it lists nothing under `ask` and `missing`. Then isolate
   the worktree, and record the phase:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" isolate --change <name> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" session --change <name> --phase deps-scan --root <root>
   ```

   On `ok: false`, show `report` and stop.

4. **Write the goal and open the merge request.** Get the template and the instruction:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/changes.mjs" instructions deps --change <name> --root <root>
   ```

   Write `## Goal` of `deps.md` at `resolvedOutputPath`. Leave the other sections empty. Then
   run its gate, commit the change directory, and open the Draft merge request. Keep its `report`:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/changes.mjs" done deps --change <name> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/propose.mjs" commit --change <name> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/forge.mjs" open --change <name> --root <root> --summary "deps: audit and fix vulnerable dependencies"
   ```

   On a refusal, correct `deps.md` from the failed gate, and run the calls again.

5. **Run the baseline.** The build and the whole suite, before any update:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" baseline --change <name> --root <root>
   ```

   On `ok: false`, show `report` and stop: the project fails before any update.

6. **Run the loop.** Record the phase `deps-fix` before the first `apply`. Start at `n = 1`. Run
   each call in turn:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" session --change <name> --phase deps-fix --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" scan --change <name> --round <n> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" plan --change <name> --round <n> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" apply --change <name> --round <n> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" scan --change <name> --round <n+1> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" converge --change <name> --round <n> --root <root>
   ```

   Read only the `report` and the refusal of each call, not the records. On a refusal, show it
   and stop. `converge` gives `next`:
   - `round`: set `n` to `n + 1`, and run `plan`, `apply`, the next `scan` and `converge` again.
     The scan of the new round `n` exists already.
   - `residual`: go to step 7.
   - `done`: skip steps 7, 8 and 9, and go to step 10.

7. **Judge the residual.** Record the phase `deps-residual`, then write the agent's input:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" session --change <name> --phase deps-residual --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" residual-input --change <name> --root <root>
   ```

   With `empty: true`, nothing is left to judge: run `deps.mjs status`, and resume at its step.
   Otherwise dispatch one agent named
   `deps-residual` at `agent`, with the text of `file` as its prompt. It edits no project file:
   the one file it writes is its reply, at `replyFile`. Check the reply:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" residual-check --change <name> --file <replyFile> --root <root>
   ```

   On `ok: false`, send `errors` to the same agent once. After a second refusal, go to step 8
   with the items of `file` from the input and no recommendation.

8. **Rule on each item.** The `report` of `residual-check` holds each item: its key, `reachable` and
   why, the `breaking` changes with their files, whether the update needs code edits, and the
   options, the recommended one first and marked `*`. On a resume here, or on a return from step 10,
   that report is not at hand: run `deps.mjs residual-input`, and take the items of its `file` with
   their judgments from `adf/changes/<name>/deps/residual.json`, by key. Ask the developer one
   question for each item, with that text and those options. An item's key is its site key
   `<package>@<version>`. A `not_affected` ruling carries the `justification` or a note. Write the
   rulings file with Write at `<root>/.adf/deps-rulings.json`. Then record the phase `deps-decide`
   and the rulings:

   ```json
   { "rulings": [{ "key": "<package>@<version>", "kind": "<option kind>", "note": "<text>" }] }
   ```

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" session --change <name> --phase deps-decide --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" decide --change <name> --file <root>/.adf/deps-rulings.json --root <root>
   ```

   On `ok: false`, correct the file from `errors`, and run `decide` again. While an update is
   staged, `decide` refuses: finish step 9 for it, or unstage it, first. Its `next` names the
   step after it: `stage`, then `apply --rulings` (step 9), `apply --rulings` alone (step 9), or
   `deps.mjs status` when no ruling needs an update.

9. **Carry out the rulings.** For a `patch`, `fork` or `replace` ruling, write its code and
   commit it with `commit.mjs`: `apply --rulings` builds and tests HEAD first. A `major` or
   `override` ruling whose item has `edits` true (the agent judged that the update needs code
   edits) runs `stage` first, as `decide`'s `next` names it. It makes the update and runs no
   build. Then edit the code, commit nothing, and run `apply --rulings`: it builds and tests the
   working tree and commits the update with the edits. With `edits` false, run `apply
   --rulings` alone, even when the item lists files under `breaking`.

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/commit.mjs" --root <root> --only <path> [--only <path> ...] --message "<type>(<scope>): <what and why>"
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" stage --change <name> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" apply --rulings --change <name> --root <root>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" scan --change <name> --round <m> --root <root>
   ```

   Here `<m>` is the `rescanRound` of the `apply --rulings` result, or `scanRound` of `deps.mjs
   status`. After the scan, run `deps.mjs status` and resume at the step it names. `decide`
   names step 8 for a finding that the update did not close, though `apply --rulings` was ok.

   On `ok: false`, show `report`:
   - after a `stage`: nothing is committed, and the tree stays as it is. Fix the code from the
     failed log, and run `apply --rulings` again. To drop the staged update, run `deps.mjs
     unstage --change <name> --root <root>`.
   - a build or a suite that failed at HEAD before any update: fix the committed code from the
     log, commit, and run `apply --rulings` again.
   - else the run wrote its record: run the scan for `rescanRound` when the result has one, then
     `deps.mjs status`, and resume at the step it names. A second `apply --rulings` carries
     nothing out for the rulings of that run; `decide` takes a new ruling for every open item.

10. **Report and review.** Record the phase `deps-verify`. Write the summary and the debt
    first, and commit `deps.md`, the records and the debt store, so the review sees them and
    nothing but the review record follows the reviewed commit. `report` writes each debt entry
    to the debt store itself:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" session --change <name> --phase deps-verify --root <root>
    node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" report --change <name> --root <root>
    node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" commit --change <name> --root <root>
    ```

    On a `report` refusal that names a gate finding with no ruling, or a fix that did not close
    one, go back to step 8 once for it. After that, the developer rules `debt`. On another
    refusal, run `deps.mjs status`, and resume at its step. A refusal that names no debt root
    names its route: follow it. Show the `report`. Then run the whole suite and the build:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" tests --change <name> --root <root>
    ```

    On a failure of `tests`, fix the code, commit the fix, and run it again. Then run the review
    as quick step 8 states it, with one round. In it, after `review.mjs round` and right before
    `review.mjs input`, write the dependency context of the reviewer:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" review-context --change <name> --root <root>
    ```

    A fix that follows the review runs `deps.mjs tests` in place of `quick.mjs tests`, and
    `review-context` again before a fresh run. A blocking finding whose fix changes a version or an
    override needs the lock file, and only `deps.mjs` installs: rule on its site in step 8, carry
    the ruling out in step 9, and run `report` and `commit` above again. Record the commit of `apply
    --rulings` as the fix. When `decide` refuses the key, put the finding to the developer as quick
    step 8 states it.

11. **End the change.** Record the phase `end`:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/ledger.mjs" session --change <name> --phase end --root <root>
    ```

    `deps.md` holds its summary from step 10: write no other. The audit's debt is in the debt store
    already: `report` wrote each entry and resolved its ledger record at it. Write no debt entry by
    hand. Run the archive's preflight and steps as quick step 9 states them, from `preflight.mjs
    --phase archive` and `archive.mjs next`; `placements` asks only for what the review left. The
    `merge` step is skipped, as for a quick change. An archive refusal that names `/adf:deps-audit
    <name>` is not a resume point here: show it, and stop. At the end, run `archive.mjs report
    --change <name> --root <main>`, and show its `report`. Name `/adf:land <name>` only when the
    report names it (`land` is not null): it runs after the merge request is merged.
