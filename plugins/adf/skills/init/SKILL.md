---
name: init
description: Set up ADF in this project, or report what is missing if it is already set up. Triggers may be phrased in any language.
---
In a runtime that does not substitute them: `${CLAUDE_PLUGIN_ROOT}` is the directory two levels above this file's directory, and `$ARGUMENTS` is the text the developer wrote after this skill's name. Outside Claude Code, read `${CLAUDE_PLUGIN_ROOT}/schema/runtimes/<runtime>.md` first: it maps this text's dispatches and questions to your tools.


Set up the ADF core in the current project. Running it again is safe: it creates only what is
missing and changes nothing that exists.

1. Run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/extensions.mjs" init
   ```

   On exit code 1, show `error` and stop.

   Then run `node "${CLAUDE_PLUGIN_ROOT}/scripts/extensions.mjs" where` and show its `warning`
   when it is not null.

2. If `branches` is null, set the branch policy. Ask the developer, in one question:
   - which branch is the integration branch, the one a change forks from and merges into.
     Offer `detectedIntegration` when it is not null;
   - which other branches nobody commits or pushes to directly, a release branch for example.
     The integration branch is always protected.

   Then run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/extensions.mjs" branches --integration <branch> [--protected <b1,b2>]
   ```

   If `branches` is not null, change nothing.

3. Seed the retrospective window, so the changes the project archived before ADF do not count
   toward its first window or make the corpus lint due at the first archive:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/init.mjs" seed
   ```

   It writes `.adf/retro/<date>-window.json` only when the integration branch has archived
   changes and no window retrospective; otherwise `reason` says why it wrote nothing. Change
   nothing on either result.

4. Read where the technical debt store lives:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/debt.mjs" root
   ```

   If `root` is null, ask the developer which directory, relative to the project root, holds
   the debt tree; offer `docs/tech-debt`. Then run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/debt.mjs" root --set <path>
   ```

   Then check the tree, which may already exist:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/debt.mjs" check
   ```

   Exit code 1 here means the tree has errors: continue, and show them in step 14.

   If `root` is not null, change nothing: the `report` of step 1 already holds the debt check.

5. Read the worktree preparation recipe, the settings' `worktreePreparation`:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/prepare.mjs" recipe
   ```

   If `steps` is empty, gather the candidates:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/prepare.mjs" candidates
   ```

   Show each candidate with its `why`, and ask the developer which to keep, and whether a
   command or an input path needs a change. Each step is a command that rebuilds what git
   ignores, such as a built shared package or generated code, and the input paths whose change
   makes it run again. When `candidates` is empty, ask whether the project builds anything a
   fresh checkout needs before its tests run; read the package scripts and the build files to
   offer one. Write only what the developer confirms, one call per step:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/prepare.mjs" add --command "<command>" --input <path> [--input <path> ...]
   ```

   If `steps` is not empty, change nothing.

6. Read what the settings hold for the whole-suite command and the worktree copies, and what
   init infers for them:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/init.mjs" suggest
   ```

   If `suite.current` is null, show each of `suite.candidates` with its `source` and `why`, and
   ask the developer for the one command that runs every test of the project with no cache; a
   candidate may need a flag that disables the cache, such as `--force`. When `candidates` is
   empty, read the package scripts and the build files to offer one. Write only what the
   developer confirms:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/suite.mjs" set --command "<command>"
   ```

   If `copies.candidates` is not empty, show them with `copies.current`, and ask which untracked
   files every worktree needs from the main checkout. Write only what the developer confirms:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/init.mjs" copies --path <path> [--path <path> ...]
   ```

   If `suite.current` is not null, change nothing for the command; if `copies.candidates` is
   empty, change nothing for the copies.

   If `trustHooks` is true, tell the developer: "Open /hooks once and trust the ADF hooks; Codex
   does not run a hook it has not trusted." Show it again in step 14.

7. Read the format command and its instructions:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" get --key formatCommand
   ```

   If `value` is null, read the project's format scripts (the `package.json` scripts, the `Makefile`, the git hook
   configuration such as `lefthook.yml` or `.husky/`) and propose one command that formats the
   files it is given, with `{files}` where the paths go, for example
   `npx biome format --write {files}`. Every commit the flow makes runs it on its paths first.
   When the developer confirms a command, record it, the command as a JSON string:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --key formatCommand --value '"<command>"'
   ```

   When the developer declines, or the project has no formatter, record nothing. If `value` is
   not null, change nothing.

8. Read the affected tests command and its instructions:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" get --key affectedTestsCommand
   ```

   If `projectValue` is null, read the project's test runner (the `package.json` scripts, the `Makefile`, the CI
   configuration) and propose one command that runs only the tests of the files it is given, with
   `{files}` where the paths go, for example `npx vitest related --run {files}`. A quick task
   runs it on the files it changed. When the developer confirms a command, record it:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --key affectedTestsCommand --value '"<command>"'
   ```

   When the packages of the project each run their own tests, one command cannot take the paths of
   all of them. Then propose a map of directories to commands, with the paths of `{files}`
   relative to the directory, and record it the same way:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --key affectedTestsCommand --value '{"<directory>":"<command>"}'
   ```

   Read each package's own `test` script for its runner: the runner can be a dependency of the root
   alone. When the developer declines, or the runner cannot select tests by file, record nothing. If
   `projectValue` is not null, change nothing. Never edit the settings file by hand: every value goes
   through a script, which checks it against the schema.

9. Read the review mode and its instructions:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" get --key reviewMode
   ```

   If `value` is null, ask the developer, in one question with `per-task` first, how apply
   reviews the code:
   - `per-task`: a review of each task and of each group merge, then the final review, which
     finds a defect while its context is fresh;
   - `final-only`: no task review and no merge review, one final review of the whole change and
     one fix loop, which costs fewer agent runs and surfaces its findings later.

   Record the answer:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" set --key reviewMode --value '"<mode>"'
   ```

   When the developer gives no answer, record nothing. If `value` is not null, change nothing.

10. Read the dependency audit settings and their instructions:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" get --key deps
   ```

   If `value` is null, read `scripts.build` in `package.json` and the project's lock file. Ask the
   developer, in one question, to confirm this proposal for `/adf:deps-audit`:
   `{"buildCommand": "<npm|pnpm|yarn> run build", "runtimeScope": "<dependencies, or bundle when a vite or webpack config exists>"}`.
   Record the confirmed JSON:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs" settings --set '<json>'
   ```

   When the developer gives no answer, record nothing. If `value` is not null, change nothing.

11. Find the lines of the project's agent instruction files (`CLAUDE.md`, `AGENTS.md` and the
   like) that name a previous flow's commands, such as `/opsx:propose` or `openspec/schemas`:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/init.mjs" scan
   ```

   It changes nothing. Do not edit these files: the developer rewords them for `/adf:*`.

12. Read the metrics switch:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/metrics.mjs" switch
    ```

    If `recorded` is false, ask the developer whether archive keeps a metrics record of each
    change; offer yes, the default. Tell them, in one or two sentences: the record holds token
    counts, times, review rounds and the agents run, read from the change's records, git and the
    local session transcripts; it stays in the repository; only the public model price page is
    fetched from the network; the retrospective uses the records to find the stages that cost
    much and catch nothing. Then run:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/metrics.mjs" switch --set <true|false>
    ```

    If `recorded` is true, change nothing.

13. Read the level models of this runtime:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" models
    ```

    If `recorded` is false, ask the developer, in one question, which model each capability
    level (`mechanical`, `integration`, `architecture`) runs on in this runtime, or none for the
    runtime's choice. Say in one sentence: a cheaper model at `mechanical` saves tokens, while
    every implementation diff is still reviewed at `integration` or above. In Claude Code, a
    model is an alias that the Agent tool takes. Record the answer:

    ```bash
    node "${CLAUDE_PLUGIN_ROOT}/scripts/settings.mjs" models --set '<map>'
    ```

    The map is `'{}'` for the runtime's choice on every level. If `recorded` is true, change
    nothing.

14. Show the `report` of step 1 as it is, with the `report` of step 2 when it ran in place of its
   branch policy line, one line `Debt store: <root>`, with `(root index created)` when step 4
   created it, and, when step 4 set the root, `Debt check: ok` or the count and every
   `file:line message` of its `errors`. On debt errors, tell the developer the flow refuses to
   read the tree until they are fixed, for example a last column `Jira` renamed to `Tracker`.
   One line `Window seed: <path>` or `Window seed: none (<reason>)` from step 3. One line
   `Worktree preparation: <n> step(s)`, one line `Whole-suite command: <command>` or
   `Whole-suite command: none; apply asks for it`, one line `Worktree copies: <paths>` or
   `Worktree copies: none`, and one line `Format command: <command>` or
   `Format command: none`, and one line `Affected tests command: <command>` or
   `Affected tests command: none`, and one line `Metrics record: on` or `Metrics record: off`
   from the `enabled` of step 12, one line `Review mode: <mode>` from step 9, `per-task` while the value stays null, one line
   `Dependency audit: <runtimeScope>, build <buildCommand>` from step 10, and one line `Level models: <map>` or
   `Level models: the runtime's choice` (an empty `models`) from step 13. Then the `report` of step 11 as it is. When `trustHooks` was true in step 6, the
   hook-trust message of step 6. The report includes the
   tracker's check and its notes when a plugin
   provides the tracker; act on a note, for example
   run `/adf-jira:setup`. When Superpowers is not available, continue: setup does not need
   Superpowers, but every command that changes a change does.

Do not commit: the developer commits the registry, `.claude/settings.json`, `.gitignore`, the
flow's settings `adf/settings.json` with its whole-suite command, worktree copies, worktree
preparation, format command, affected tests command, review mode, dependency audit settings and level models, the planning guide `adf/guide.md`,
the review prompt, the window seed and the debt tree's root index.

End with this note to the developer: commit the setup and merge it into the integration branch
before the first `/adf:propose`. A change's worktree forks from the integration branch and its
provisioning reads the registry and the settings from that worktree's own copy, so a change
opened before the setup merges never sees it, and a later change to the registry or the
settings on the integration branch reaches a change already open only when that branch is merged
into it.
