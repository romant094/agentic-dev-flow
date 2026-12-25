<!-- sources:
- plugins/adf/skills/init/**
- plugins/adf/skills/add/**
- plugins/adf/hooks/hooks.json
- plugins/adf-english-check/hooks/hooks.json
- plugins/adf-npm-workspaces/hooks/hooks.json
- plugins/*/adf-extension.json
- plugins/adf/scripts/lib/superpowers.mjs
-->

# What the install changes

This page says what ADF writes in your project and on your machine, and what it does in your other projects. Read it before [the install](claude-code.md).

The facts about the install come from a run of ADF v0.24.0 with Claude Code 2.1.352 in an empty home directory. The Codex install was not run: see [the Codex page](codex.md).

## In short

- An install at project scope works in that project only. Your other projects do not change.
- No install writes a file of your project, except `.claude/settings.json` at project scope.
- ADF does not change the setup of `git`, `glab`, `gh` or Jira.
- Every plugin except `adf` is optional.

## What an install writes

| Command | In the project | On the machine |
|---|---|---|
| `claude plugin marketplace add <source> --scope project` | The marketplace in `.claude/settings.json`. | A clone of the marketplace and its record in `~/.claude/plugins/`. |
| `claude plugin install <plugin> --scope project` | The plugin, and Superpowers with `adf`, under `enabledPlugins` in `.claude/settings.json`. | The plugin's files and its install record in `~/.claude/plugins/`. |
| the same commands with `--scope user` | Nothing. | The files above. The marketplace and the plugin go into `~/.claude/settings.json`. |

## What the first commands write

| Command | What it writes |
|---|---|
| `/adf:init` | The files that [Set up the project](claude-code.md#set-up-the-project) lists. It does not commit. |
| `/adf:add adf-gitlab@agentic-dev-flow` | The registry entry and `.gitlab/merge_request_templates/adf.md`. |
| `/adf:add adf-memory@agentic-dev-flow` | The registry entry and three pages in `.claude/memory/`: `index.md`, `log.md` and `system.md`. |
| `/adf:add` with any other plugin | The registry entry only. |
| `/adf-jira:setup` | The Jira profile in `.claude/jira/profile/`. |

The registry is `.claude/adf-extensions.json`.

## What the plugins use outside the project

| Plugin | What it uses |
|---|---|
| `adf-gitlab` | The login of your `glab`. It keeps no credentials of its own. |
| `adf-maintainer` | The login of your `gh`. |
| `adf-jira` | A Jira token from the environment, the env file of the project or `~/.claude/.env`. It never writes the token. |
| `adf-postgres` | Your database server: one database for each worktree, removed with the worktree. |

## In your other projects

### After an install at project scope

`claude plugin list` in another project shows the plugin as disabled. Its skills and hooks do not load there.

### After an install at user scope

The plugin is enabled in every project. A run in a project without `/adf:init` gave these results:

| What | In a project without `/adf:init` |
|---|---|
| The skills | They are in the list of every session. An unrelated request, for example "quick fix", can start `/adf:quick`. |
| The context | `claude plugin details` estimates about 770 tokens for `adf` in each session, and about 854 for `adf-jira`. |
| The start hook of `adf` | It looks for a newer release. It prints nothing when there is none. |
| The commit hook of `adf-english-check` | It allows every commit. |
| The hook of `adf-npm-workspaces` | It allows every `npm` command. |
| The Superpowers start hook | It adds the Superpowers instructions to every session. This is a hook of Superpowers, not of ADF. |
| `/adf:propose` and `/adf:quick` | They stop, name `/adf:init` and write nothing. In v0.24.0, `/adf:quick` wrote `.superpowers/` first. |

Use project scope, unless you want the flow in every project.

Not checked: a full interactive session at user scope. The run called the hooks and the scripts directly.

## The Superpowers release

The install takes the newest Superpowers. This release of ADF is checked on Superpowers 6 only. On a newer major release, the preflight of `/adf:propose`, `/adf:quick` and `/adf:apply` shows a warning and goes on. The work for Superpowers 7 is in [issue 56](https://github.com/romant094/agentic-dev-flow/issues/56).

## Remove ADF

1. Run `claude plugin uninstall <plugin> --scope <scope>` for each plugin.
2. Remove the files that `/adf:init` and `/adf:add` wrote, when you do not need the records.

Not checked: which entries `claude plugin uninstall` leaves in the settings.
