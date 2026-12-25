---
name: apply
description: Apply a change - execute its plan task by task with subagents, in its own worktree. Triggers may be phrased in any language.
argument-hint: <change-name>
effort: medium
---
In a runtime that does not substitute them: `${CLAUDE_PLUGIN_ROOT}` is the directory two levels above this file's directory, and `$ARGUMENTS` is the text the developer wrote after this skill's name. Outside Claude Code, read `${CLAUDE_PLUGIN_ROOT}/schema/runtimes/<runtime>.md` first: it maps this text's dispatches and questions to your tools.


Apply a change: execute its `plan.md` through `superpowers:subagent-driven-development`, task
group by task group, in the change's worktree. Apply implements; it writes no artifact. Verify
and review come after it.

The rules this command follows are stated in full in the apply instruction,
`${CLAUDE_PLUGIN_ROOT}/schema/instructions/apply.md`, which step 3 delivers in parts.
What a dispatched agent is told is stated in full in the prompt skeletons under
`${CLAUDE_PLUGIN_ROOT}/schema/prompts/`, filled by `dispatch.mjs prompt`. Change selection is
stated in full in `${CLAUDE_PLUGIN_ROOT}/schema/instructions/resolve.md`.

Run every script call below as one plain command per Bash call, and read its JSON from the
output: the rules for tools are stated in full under `## Tools` in
`${CLAUDE_PLUGIN_ROOT}/schema/prompts/frame.md`, and they bind this session too.

A question that needs more than one file opened goes to a read-only agent that returns a
verdict, `dispatch.mjs prompt --role investigate --topic <word>`. Read one named file directly.
Keep raw suite and script output out of your context where a pass or fail line answers.

**Input:** `$ARGUMENTS` is the change name, optional. Without it, a change the conversation
names is passed as the name; otherwise the active change answers in step 1.

1. **Select the change.** Follow the resolve instruction: run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/changes.mjs" active [--change <name>]`, which answers
   without asking unless `ask` is true, and say `Using change: <name> in <root>`. From here on, pass `--change <name>
   --root <root>` to every core script and run git with `git -C <root>`.

2. **Check that Superpowers is available.** The preflight runs that gate (the check of
   `scripts/superpowers.mjs`) and every other check apply makes before its first step, in one
   call:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/preflight.mjs" --phase apply --change <name> --root <root>
   ```

   Run it only with the resolved name, never a placeholder. When it gives a `warning`, show it
   once and go on. If `ok` is false, stop, print
   `refusal` verbatim, and modify nothing: a refused gate names its install command, a refused
   place means a commit there would bypass the merge request, and a `blocked` state means edit
   no source file. The way forward is `/adf:propose <name>`, which continues the artifacts up to
   the plan; re-running apply will not create them. `planFindings` are corrected in the plan
   before anything is dispatched. Then provision the change worktree, as the apply instruction
   states:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/workspace.mjs" provision --change <name> --root <root>
   ```

3. **Get the apply instructions.**

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/changes.mjs" instructions apply --change <name> --root <root>
   ```

   Read every file listed under `contextFiles`, and `guides`; never assume a file name.
   `instruction` is the first part of the procedure for step 5, `part` its name. `parts` lists
   every part, with `when` it is read and the `command` that prints it: read each part at that
   point, one command per part, the same command with `--part <name>`. Read `records` now too.
   Never print the instruction file whole, and never filter a part through another command.

4. **Show the progress.** Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/apply-status.mjs" --change <name> --root <root>` and
   show the schema (`schemaName` from step 3), "N/M tasks complete" from `progress`, the
   `remaining` tasks, and the test-driven tasks from `testFirst`.

5. **Implement.** Follow the instruction's parts to the end: invoke
   `superpowers:subagent-driven-development`, dispatch by wave into the group worktrees under the
   tree guard, validate every reply, tick each task as it completes, merge, review and finish
   each group (in review mode `final-only`, the `final-only` part replaces the task and merge
   reviews), then run the final review (its exact commands are in the `finish` part), the
   reuse sweep and the whole suite, and commit the test record last. Do not implement a task yourself. Stop where the skill would invoke
   `superpowers:finishing-a-development-branch`.

   Keep each change within its task's **Files:** block. Keep going until every task is done or
   apply is blocked. Pause, report and wait in these cases; never guess:
   - a task is ambiguous, or a requirement unclear: ask before it is dispatched;
   - the implementation shows that an artifact is wrong: name the artifact and suggest the
     update;
   - a task would change a file outside its `**Files:**` block for a reason the instruction does
     not cover;
   - a blocker, an error, a refused tree guard, a blocked group, an open sweep finding, or a
     suite failure that does not also fail on the base.

   If a skill cannot be invoked, stop and report which one is missing (see the apply
   instruction).

6. **Report.**

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/apply-status.mjs" --change <name> --root <root> --report
   ```

   Show `report` as it is: the Complete block in full, or the Paused block with `<the issue>`
   and each `<option>` written by you. End with what is blocked on the developer, if anything,
   and the next step: `/adf:verify`.
