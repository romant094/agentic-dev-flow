<!-- sources:
- plugins/adf-jira/skills/bulk/**
- plugins/adf-jira/skills/comment/**
- plugins/adf-jira/skills/epic/**
- plugins/adf-jira/skills/setup/**
- plugins/adf-jira/skills/sync-debt/**
- plugins/adf-jira/skills/task/**
- plugins/adf-jira/skills/versions/**
- plugins/adf-jira/skills/worklog/**
- plugins/adf-jira/references/**
- plugins/adf-jira/scripts/*.mjs
- plugins/adf-jira/scripts/lib/*.mjs
- plugins/adf-jira/adf-extension.json
- plugins/adf-jira/templates/**
- plugins/adf-jira/env.example
-->

# `adf-jira`

`adf-jira` provides the `tracker` role on Jira Server and Data Center, over REST v2. At propose, the core gathers the issues that a change can take. It moves the taken issues to the start status. After the merge, `/adf:land` writes one templated comment for each issue and hands it to the tester. See [the tracker role](../extension-points/contract/tracker.md).

The plugin also ships standalone Jira skills:

- `/adf-jira:bulk`
- `/adf-jira:comment`
- `/adf-jira:epic`
- `/adf-jira:setup`
- `/adf-jira:sync-debt`
- `/adf-jira:task`
- `/adf-jira:versions`
- `/adf-jira:worklog`

Every write has two phases. The plugin builds a plan and shows it. It applies the plan only after the developer's yes.

## Install and enable

1. Install the plugin.
2. Enable it with its configuration.
3. Copy the env file template and set `JIRA_PAT` (see "Credentials").
4. Run `/adf-jira:setup` once.

```
claude plugin install adf-jira@agentic-dev-flow --scope project
/adf:add adf-jira@agentic-dev-flow '{"baseUrl":"https://jira.example.com","allowlist":["PROJ"],"statuses":{"initial":"Opened","start":"In Progress","handoff":"Review"}}'
```

The Codex form is on [the Codex page](../getting-started/codex.md).

`/adf-jira:setup` discovers the workflow of the project. It writes the profile that every skill and operation reads. It also shows which routes between the chosen statuses nothing proved, because no issue of the type sits in a status on the way.

## Configure

The `config` object of the entry in `.claude/adf-extensions.json`. It is committed and holds nothing secret.

| Key | Default | Meaning |
|---|---|---|
| `baseUrl` | `JIRA_URL` from the env file | The Jira base URL, such as `https://jira.example.com`. |
| `allowlist` | `JIRA_ALLOWED_PROJECTS` from the env file | The project keys that the plugin may read and write. A plan that touches any other project is refused whole, never filtered. An empty list is refused. |
| `profileDir` | `.claude/jira/profile` | Where the profile lives: `discovered.json`, `local.md` (personal, ignored by git) and `conventions.md` (the team's, committed). |
| `debtEpic` | none | Kept for compatibility only. The debt epic is a team fact: record it in `conventions.md`, and the skill passes it as `--epic <KEY>` to `sync-debt`. `--epic` wins; both given with different keys is refused. |
| `fields` | `[]` | Field names, as the field map of the profile spells them, that `gather` reads for each issue, for example `["Reproduce steps", "Expected result"]`. |
| `statuses` | `{ "initial": null, "start": "In Progress", "handoff": null, "excluded": [] }` | See the table below. |
| `commentTemplate` | `templates/handoff.md` of the plugin | A project file that replaces the hand-off comment template. |
| `correctionTemplate` | `templates/corrections.md` of the plugin | A project file that replaces the correction comment template of `start`. |
| `debtTemplate` | `templates/debt.md` of the plugin | A project file that replaces the description template of the issue of a debt group (`/adf-jira:sync-debt`). Its first non-blank line above the entries block and its last non-blank line below it mark the block that sync-debt owns in a description. A template without them is refused. The last line must be unique: a template is refused when another of its lines can render as the last line. Changing the first or last line orphans the blocks already in Jira. |
| `envFile` | `.claude/.env` | The env file of the project, relative to the main checkout. |

The keys of `statuses`:

| Key | Meaning |
|---|---|
| `initial` | The status where a new issue starts. `/adf-jira:sync-debt` edits the issue of a group only while it is in this status, and refuses to plan an edit without it. `handoff` routes a partial issue back to it. |
| `start` | The status where `start` moves an issue. |
| `handoff` | The status where `handoff` moves a taken issue. Required for a hand-off. |
| `excluded` | Statuses that keep an issue out of the scope of a change, besides the closed ones. An example is a suspended status. |

The plugin refuses an unknown key, so a typo does not pass silently. The status names are the team's. Record them in `conventions.md` too. `/adf-jira:setup` asks for them.

## Credentials

The token and the personal logins stay in the env file. Git never commits it. Copy `env.example` to `.claude/.env`, or to the path in `envFile`. Then fill in `JIRA_PAT`. The other keys are optional.

```
cp <adf-jira plugin dir>/env.example .claude/.env
git check-ignore -v .claude/.env
```

The second command checks that git ignores the file.

| Key | Use |
|---|---|
| `JIRA_PAT` | The personal access token, sent as a bearer token. Required. Create it in Jira: avatar, Profile, Personal Access Tokens, Create token. Give it a finite expiry. Jira Server and Data Center 8.14 and later support it. |
| `JIRA_ASSIGNEE` | The login of the developer: the assignee at `start`, and the reporter and assignee of the issues that the skills create. Empty: `start` and `handoff` use the account of the token, and a plan of a skill that names `<JIRA_ASSIGNEE>` is refused. |
| `JIRA_QA` | The login of the tester: the assignee at `handoff`. Required for a hand-off. |
| `JIRA_PM` | The login of the project manager, for a bulk close. |
| `JIRA_GIT_AUTHOR` | The git author name of the developer, for a worklog built from commits. It is not secret: `profile.mjs` prints it as `gitAuthor`. |
| `JIRA_DEFAULT_PROJECT` | The project that a command uses when it names none. |
| `JIRA_URL`, `JIRA_ALLOWED_PROJECTS` | Used only when the config sets no `baseUrl` or `allowlist`. `JIRA_ALLOWED_PROJECTS` is a comma-separated list of project keys. |

The order of resolution is the process environment, then the env file of the project, then `~/.claude/.env`. The first non-empty value wins. The plugin reads the env file and the profile from the main checkout, so the worktree of a change uses the same ones.

The agent never reads the env file. The scripts of the plugin read it inside their own process. Their diagnostics name a variable, its layer and its length, never its value.

A plan names a login only as a placeholder: `<JIRA_ASSIGNEE>`, `<JIRA_PM>` or `<JIRA_QA>`. The apply process resolves it. The plan file keeps the placeholder. The preview prints the resolved login, which is not a secret.

## The tracker role

The core runs `node <plugin>/scripts/tracker.mjs <operation>` and writes one JSON object to stdin: `{ "root": "<host or worktree root>", "config": { ... }, "input": { ... } }`.

The plugin prints one JSON object. Its `state` is `done`, `degraded` or `refused`. A refusal carries `error`. The exit code is 0 for `done` and `degraded`, and 1 for `refused`.

| Operation | Input | Result when `done` |
|---|---|---|
| `check` | `{}` | `tool: "ready"`, `account` (the login of the token, from `/rest/api/2/myself`), `sources` (name, layer and length of each env value), `profile.discoveredAt` |
| `gather` | `keys` (issue keys), `text`, or both; `change`; `stateDir` (absolute) | `items` and `notes`; one JSON file for each issue in `stateDir` |
| `bugs` | `change`; `stateDir` (absolute) | `items` and `notes`; the items have the shape of `gather`'s, every one of kind `bug`, open and not excluded |
| `start` | `items: [{ key, corrections, answers }]`, `stateDir`; `apply` (a plan id) | without `apply`: `held: true`, `plan`, `file`, `preview`; with it: `applied` (keys), `skipped` and `failed` (`{ key, reason }`), `aborted` |
| `handoff` | `items: [{ key, state, fields }]`, `mr: { url } \| null`, `stateDir`; `apply` | as `start` |

`gather` and `bugs` need `change` and refuse without it. `start` and `handoff` accept and ignore it. `start` also ignores the `state` of an item.

With no `adf-jira` entry, the role is `none`. The core skips every tracker step and says so.

### When the check degrades

`check` is `degraded` with `tool` and `hint`. It sends nothing past the probe.

| `tool` | Cause |
|---|---|
| `missing` | No env file, or no `JIRA_PAT`. The hint names the template to copy. |
| `unauthenticated` | Jira answered 401 or 403 to `/myself`. The hint says to create a new token. |
| `unconfigured` | No `baseUrl` or `allowlist`, no profile, or a profile more than 7 days old. The hint names the config to set, or `/adf-jira:setup`. |

`gather`, `start` and `handoff` degrade the same way when the env or the profile is not ready.

### The gather operation

`gather` reads each issue that `keys` names. For a `text`, it reads the open issues of the allowlisted projects whose text matches, at most 20. It also reads one level of related issues: the parent, the sub-tasks and the linked issues. A key outside the allowlist goes into `notes` and is never fetched.

The file of an issue holds its description, all its comments, the `config.fields` values, and its parent, sub-tasks and links.

Each item is `{ key, url, kind, subtask, title, status, open, parent, subtasks, links: [{ key, relation }], named, via, branchToken, branchRank, excluded, flags, file }`.

- `kind` is `bug` (an issue type whose name contains "bug"), `sub-task`, `epic`, `story` or `task`.
- `excluded` is the reason an issue is out of scope: a closed status, or one of `statuses.excluded`. Otherwise it is `null`.
- `flags` holds one line when the latest comment of an excluded issue is newer than its move into its status. The status may be stale.
- `named` is true for a key in `keys`. With no `keys`, it is true for a hit of the text search.
- `branchToken` is the key.
- `branchRank` orders the branch key: a named sub-task first, then the lowest sub-task, then the lowest bug (a sub-bug too), then a named task.
- Among named issues, the first in `keys` wins. Only hits of the text search tie, and a tie is for the developer to decide.
- An excluded issue and an epic have a `null` rank.

### The bugs operation

`bugs` finds the open bugs of the allowlisted projects. The bug issue types are the issue types of `discovered.json` whose name contains "bug". It searches for open issues of those types, at most 20, the most recently updated first. It then reads each issue as `gather` does, but reads no related issue. It returns the items of kind `bug` that are open and not excluded.

With no bug issue type in the profile, `bugs` returns no item and the note "the profile has no bug issue type".

### The start operation

`start` without `apply` builds a plan in `stateDir` and sends nothing. For each issue, the plan holds these rows:

1. The developer as assignee, when the issue is not assigned to the developer. This row comes first, because a workflow may offer the start transition to the assignee only.
2. The shortest route from the status of the issue to `statuses.start`.
3. For an item with `corrections`, the correction comment. It holds the corrections and the `answers` of the developer. The plugin renders it with `templates/corrections.md`, or with the file named by `config.correctionTemplate`. The template has one `<!-- corrected -->` section, and lists `corrections` and `answers`. A correction line is `what: now (was was)`. A correction with no `what`, or with `what` equal to `now`, drops the subject: the line is `now (was was)`, or `now` alone when there is no `was`. A quick task's estimate gives each correction as one text.

An item gets the correction comment when its verdict is `corrected` or it has corrections. Any other item gets no comment. The plan skips an issue with its reason when:

- the issue has no route;
- the route goes through an unsampled status;
- the screen of a hop requires a field;
- there is nothing to do.

With `apply: <plan id>`, the plan runs.

### The handoff operation

`handoff` checks the fields first. It sends nothing on an error. The rows depend on the state of the item:

| State | Fields | The rows |
|---|---|---|
| `taken` | `done`, `test` (lists); `commit` | the route to `statuses.handoff`, the comment, then the tester (`JIRA_QA`) as assignee; every action on the issue first, the assignee last |
| `partial` | `done`, `test`, `remains` (lists); `commit` | the route back to `statuses.initial`, never through `statuses.handoff`, then the comment; with no `statuses.initial`, the comment only and the status stays; `check` then notes that `config.statuses.initial` is unset; with `statuses.initial` set but no route back, the comment only and the status stays, and `unmoved` in the plan names why |
| `not-reproduced` | `tried`, `commit`; `test` | as `taken`: the comment says the issue does not reproduce on that commit, and the tester retests it |

Before it plans the route of a `taken` or `not-reproduced` issue, the plugin asks Jira which transitions the developer may run on the issue now (`GET /rest/api/2/issue/<key>/transitions?expand=transitions.fields`). Jira applies the workflow's conditions there. The rows follow the answer:

- Jira offers the route's first transition: transition, comment, tester. The plugin does not take the issue.
- Jira does not offer it, and the issue is not assigned to the developer: the developer as assignee first, then transition, comment, tester. The preview names both: `assignee <developer> first; <route>; assignee <tester>`.
- Jira does not offer it, and the issue is the developer's already: the plan skips the issue. The reason names the transition and the status.
- The transition's screen requires a field that the plan does not fill: the plan skips the issue. The reason names the field. A field with a default value does not count. The plugin never fills a required field, the assignee included.

The issue can change between the plan and your yes. So, before each of these transitions, apply asks Jira again. When the transition is not offered, or a required field is missing, the row fails. Its reason names the transition and the status, or the field. Apply sends nothing more for that issue, and never adds a row that the plan does not show. A `partial` issue is not checked this way.

The required fields are the core's. The core sends every text field as a list of one-line texts. The plugin checks them again before it sends anything. It refuses three things: a field that is not such a list, a text that holds a link or a URL, and a `commit` that is not a commit hash. The core checks the wording. The plugin renders the markup.

### Held plans and resume

A plan is `start-<UTC stamp>` or `handoff-<UTC stamp>`. It is a file in `stateDir`, with a digest of its rows. Before it applies a plan, the plugin refuses:

- a plan whose allowlist reaches past the configured one;
- a plan built against an older profile than the current one;
- a plan whose rows no longer match the digest, as after an edit by hand.

For a refused plan, run `start` or `handoff` again without `apply` to get a new plan.

Each write of an issue is its own row. The `step` is `transition`, `assignee` or `comment`. Each row checks the status it expects before it runs. The comment of a partial hand-off checks no status when the issue has no initial status or no route back. When the plan routes the issue back to `statuses.initial`, the comment row expects that status.

A rerun with the same plan id resumes from the state of each row. A row that is done is not sent again. So a hand-off that failed after its transition posts only the comment. A comment row also reads the comments of the issue. It posts nothing when a comment with the same body is there. An issue that someone moved by hand since the plan was built is skipped as drifted, not failed.

The result names each issue once: `applied` when every row of it is done, `failed` when a row failed, else `skipped`. A reason starts with the step of the row. Three failures in a row stop the run. Fix the cause, then rerun the same plan.

## The hand-off comment

The script renders the comment from the fields, in Jira wiki markup, with `templates/handoff.md`. The template has one section for each state. A marker line opens each section: `<!-- taken -->`, `<!-- partial -->` or `<!-- not-reproduced -->`.

Inside a section, the plugin replaces a placeholder in double braces.

- `done`, `test`, `remains` and `tried` are lists. A line that holds one repeats once for each item.
- `commit` is the commit hash.
- `mr` is the merge request URL. Its line appears only when the core passes `mr`. The core does it only with a forge.
- A line that holds an empty value is dropped.
- A block stays only when its value is not empty. `#name` opens the block and `/name` closes it. Each marker is in double braces on its own line.

The plugin escapes agent text, so a bracket or a brace opens no link or macro.

To change the comment:

1. Copy `templates/handoff.md` into the project.
2. Edit the copy.
3. Name the copy in `config.commentTemplate`.

The plugin refuses a template without the three sections, with an unknown placeholder, or with an unclosed block. Every comment then has the shape of the template of the project.

## Skills

| Skill | Does |
|---|---|
| `/adf-jira:setup` | Discovers the API facts of the project into `discovered.json`. It samples each pair of issue type and status, and recommends statuses from that record. It interviews for `conventions.md` and `local.md`, and offers to import an existing personal layer (`profile.importLocal`) instead. It refuses to write while git does not ignore the personal files. |
| `/adf-jira:bulk` | Status changes and field edits across a JQL selection. Each issue goes on its own route. |
| `/adf-jira:comment` | Writes a comment, or rewrites one by id, on one issue or on a selection. |
| `/adf-jira:epic` | An epic with its children and estimates, and the rollup read from the sum fields of Jira. |
| `/adf-jira:task` | One issue with the fields that its type requires, drafted or created. |
| `/adf-jira:versions` | Creates, renames, dates and releases the versions of a project. A release moves the unresolved issues to another version. It reads `conventions.md` for the rules about versions, and never reads `local.md`. It never deletes, archives or merges a version. |
| `/adf-jira:worklog` | Fills worklogs by the own practice of the developer, kept in `local.md`. It reads `conventions.md` first, then `local.md`. On a point both cover, `local.md` wins, and the preview names the override once. |
| `/adf-jira:sync-debt` | Mirrors the debt tree of the core into the debt epic (recorded in `conventions.md`, passed as `--epic`), in one direction. It makes one issue for each group of related entries, with the priority, the assignee and the justification line of the team rules, and links it to the issues its entries name. The agent decides only the grouping. It writes each key back with `debt.mjs track` of the core. |

## Links, priority and assignee

`plugins/adf-jira/references/links.md` holds the default link table. `task`, `epic`, `bulk`, `comment` and `sync-debt` read it. A blocking issue gets a `Blocks` link. A duplicate gets a `Duplicate` link. An issue covered by another, or a follow-up on the same topic, gets a `Relates` link. A child of an epic takes `parent` only. A relation is always a Jira link: a key in a comment never replaces it. Each name maps to a type in the `linkTypes` of `discovered.json`; when no type has that name, the skill asks and records the mapping in `conventions.md`. The consolidation resolution comes from `conventions.md`. `inwardIssue` is the issue the sentence starts with, and the plan summary prints one line `A <outward text> B` for each link step of a row, next to the row's create or transition shape. The skill reads the first non-symmetric link on an instance back once to confirm the direction.

`task` and `epic` set the priority and the assignee of a new issue by the rules in `conventions.md`, and add the justification line to the description when the team asks for one. The priority is a name from the `priorities` of the type in `discovered.json`. The estimate stays the decision of the developer. When `conventions.md` records no rule, the skill asks and records the answer.

`/adf-jira:setup` asks for these rules in step 4: the debt epic, the priority rule and the justification line, the assignee of a new issue, the link type mapping, and the consolidation resolution. The profile layers have an order: `conventions.md` comes first, and `local.md` may override a team rule for one developer. Only `worklog` reads `local.md`.

## Scripts

The skills run the scripts of the plugin:

| Script | Does |
|---|---|
| `scripts/profile.mjs [--skill <name>]` | Prints the paths of the profile, whether git ignores the personal files, the age of the profile, the non-secret config, `gitAuthor` (`JIRA_GIT_AUTHOR`, `null` when unset) and `profile.importLocal` (an existing personal layer outside the profile directory, or `null`). With `--skill`, it prints the plan directory of that skill. It reads the env file for that one value, prints no other, and calls nothing. |
| `scripts/discover.mjs [<KEY>]` | Writes `discovered.json`: for each issue type, the transitions from each status. It reads them with a GET on one issue for each pair of type and status, and prefers one assigned to the account. It keeps the transitions that the API marks conditional or unavailable. It also writes `workflow`, their union keyed by status, for the route solver. For each issue type it writes `fields` (every field id on the create screen) and `priorities` (the names the `priority` field allows, empty when the create screen has no `priority`). It writes `linkTypes` (`id`, `name`, `inward` and `outward` text of each Jira issue link type); it writes an empty list when the instance answers 404 or no list, as when issue linking is disabled, and a plan with a link step is then refused. It writes `statusCategories`, the category of each status. It prints the record of each type, with the category of each status, the link types and the priority of each type. |
| `scripts/routes.mjs [--initial <s>] [--start <s>] [--handoff <s>]` | Checks the routes between the chosen statuses on `discovered.json`, for each issue type: the start, the hand-off and the return of a partial issue. The options check a candidate in place of the configured status. A route is `verified`, `conditional`, `blocked` (a transition requires a field), `unverified` (it crosses a status with no issue to sample), `none` or `missing`. It is a report: the flow plans a move on the workflows of all types together, so Jira can still refuse a planned transition for one type. `closed` lists the statuses of category `done`, which stay out of a scope with no `excluded` entry. It calls no network. |
| `scripts/read-issues.mjs "<JQL>" [out]` | Reads issues. A result outside the allowlist fails the read. It refuses an output path that git does not ignore, before the read. |
| `scripts/read-comments.mjs "<KEY>" [out]` | Reads every comment of an issue, with its id. It checks the allowlist before the request. |
| `scripts/apply-plan.mjs <plan> [--confirm]` | Prints the summary of the plan and records a digest of its rows. With `--confirm`, it applies the plan. It refuses a plan that git does not ignore. With `--confirm`, it also refuses a plan whose summary was never printed, or whose rows changed since. Print the summary again and show it to the developer. Before it prints or applies anything, it refuses the whole plan in two cases. First, a `link` step names a type that is not in `linkTypes` of `discovered.json`, or the profile has no `linkTypes`. Second, a create row in the discovered project has no `priority` while its create screen takes one, or has a priority that the screen does not allow, or its issue type has no `fields` in the profile. For both, refresh the profile with `/adf-jira:setup`. A refused plan gets no digest. |
| `scripts/sync-debt.mjs state\|check-groups\|plan\|track` | The steps of `/adf-jira:sync-debt`: the groups of the tree and its keyless entries, the checked grouping, the create, edit and link plans, and the write-back of the keys of the applied rows. `state [--epic <KEY>]` reads Jira, read-only: the status of each group's issue, the groups whose issue is closed or missing (a group key outside the allowlist is listed under `foreign` and never read), the open children of the debt epic and the open bugs that no entry holds (written to `.adf/jira/sync-debt/candidates-<date>-<time>.json`, with one line each), and the issue keys the entry titles mention. `check-groups --file <grouping.json> [--type <issue type>] [--epic <KEY>]` reads, read-only, the issue of each tree group (inside the allowlist) and the other keys the grouping names. A join names a group in the tree or an unclaimed candidate (an open child of the debt epic, or a bug no entry holds), and only while its issue is in `statuses.initial`: an issue in work or closed is refused with its status. A new group in `create` takes `priority` (required, and one of the create screen's list, when the screen of `--type` has `priority`; `--type` is required when a group is created), an optional one-line `justification` of at most 255 characters, and optional `relates` keys that are in the allowlist and exist in Jira. A key outside the allowlist is never read. `plan --file <grouping.json> [--type <issue type> --attach parent\|epic-link --assignee <JIRA_PM>\|<JIRA_ASSIGNEE>\|<JIRA_QA>\|none] [--epic <KEY>] [--relates <link type>]` makes the same Jira read as `check-groups` and writes up to three plans. `--type`, `--attach` and `--assignee` are required when a group is created. The create plan has one row for each new group. The row sets the `priority` and the assignee (`none` leaves the field out). Its description is the `justification` line, a blank line, and the block of the template. After the create, the row links `(new)` to each key in `relates` and in the `mentions` of its entries, with the link type of `--relates` (default `Relates`). `plan` reads each mentioned key once. A key that Jira does not know gets no link, and the preview names it with the entries that mention it. The edit plan has one row for each group whose issue is in `statuses.initial`, a joined candidate included. Its one `descriptionBlock` step rewrites only the block that the template marks. So a description that a person wrote stays above the block, and the justification line stays too. A description of the previous one-entry template is replaced whole. The block of a joined candidate lists only its joining entries. A group in work, closed, missing or outside the allowlist gets no edit row, and the preview names it with its status or reason. The link plan has one row for each open issue (initial or in work) of an existing group, with a link to each key that its entries mention. A closed issue gets none. The script checks `--relates` against `linkTypes` only when it writes a link step. A create row that made its issue and then failed a later step (a link) is listed under `createdUnfinished` by `track`, and its entries get the new key all the same. Apply the plan again to post the missing links: the create step is not sent twice. `track` takes the link plan too: it lists the applied rows under `linked` and the other rows under `notApplied`, and writes nothing to the tree for them. `track` calls no Jira. |
| `scripts/versions.mjs list\|plan` | The steps of `/adf-jira:versions`. Both read Jira, read-only. `list [--project <KEY>]` prints the versions of the project (default: `JIRA_DEFAULT_PROJECT`, else the first allowlisted one) with `id`, `name`, `released`, `archived`, `startDate` and `releaseDate`. A project outside the allowlist is refused. `plan --file <changes.json>` checks the changes and writes a plan of operation `version` under `.adf/jira/versions/`. See [Versions](#versions). |
| `scripts/core-debt.mjs <args>` | Runs `scripts/debt.mjs` of the core with the same arguments. The core is beside this plugin in a checkout. Otherwise it is the `adf` plugin of this marketplace, found in the install records of Claude Code. With no record, it is the highest version of `adf` in the plugin cache. |

The plan runner is idempotent. A create step runs only when its row has no `createdKey`, so a rerun creates no second issue. A link step reads `(new)` as the key that the row's create step recorded. Before it posts, it reads the links of the issue. It posts nothing when a link of the same type to the same other issue exists, and it notes that in the row. A `descriptionBlock` step `{ start, end, whole?, text }` rewrites only the part of the description that the script owns. In order: when `whole` matches the whole description, it replaces all of it. Else it replaces the lines from the first line that equals `start` (trimmed) to the next line that `end` matches. A start line with no later end line, or an end line with no start line, skips the row as drifted, with the message to fix the description by hand. Else it appends `text` after a blank line. It sends nothing when the result equals the description, and counts the row as unchanged.

`read-issues.mjs` and `read-comments.mjs` print JSON on stdout when you give no output path. `JIRA_READ_VERBOSE=1` adds the env diagnostics on stderr.

Each skill writes its plans under `.adf/jira/<skill>/` in the main checkout, like the env file and the profile. So the plans of `bulk`, `comment`, `epic`, `sync-debt`, `task`, `versions` and `worklog` stay apart. `profile.mjs --skill <skill>` reports the directory as `plans.dir`, and reports whether git ignores it as `plans.ignored`. A plan is local and never committed. `apply-plan.mjs` refuses a plan that git does not ignore.

`/adf:init` makes git ignore `.adf/`. In a project set up before it did, add `.adf/jira/` to `.gitignore`. The plans of the tracker role stay in the state directory of the core.

## Versions

`/adf-jira:versions` changes the versions of one project through the same two-phase gate as every other write. The developer's words become a changes file:

```json
{
  "version": 1,
  "project": "PROJ",
  "changes": [
    { "create": { "name": "1.3.0", "startDate": "2027-04-17", "releaseDate": "2027-08-17" } },
    { "rename": { "name": "1.2", "to": "1.2.0" } },
    { "dates": { "name": "1.2.0", "releaseDate": "2027-04-16" } },
    { "release": { "name": "1.1", "date": "2026-12-15", "moveUnfixedTo": "1.2.0" } }
  ]
}
```

`versions.mjs plan --file <changes.json>` reads the versions now and checks each change against the versions as the earlier changes leave them, so the example above passes. It checks in this order: the shape of the file, the allowlist, then the changes against the versions in Jira. It refuses at the first of these with an error, and lists all the errors of that check:

- a project outside the allowlist;
- a create of a name that exists;
- a rename, dates change or release of a name that does not exist;
- a rename to a name that exists, or that any version holds now even when an earlier change frees it (rename to it in a later plan);
- a release of a released version;
- a `moveUnfixedTo` that names a missing version, a released one, the released version itself, a version that the same plan creates (create it in an earlier plan first), or a version that another change of the same plan releases (release it in a later plan);
- a date that is not `YYYY-MM-DD`;
- a key outside the fields of its change kind (`create` and `dates`: `name`, `startDate`, `releaseDate`; `rename`: `name`, `to`; `release`: `name`, `date`, `moveUnfixedTo`), a change with zero or several kinds, or an unknown top-level key (the file takes `version`, `project`, `changes`).

A row is one version. The changes to one version merge into one row with one `version` step: a rename and a dates change make one update, and a dates change of a version created in the same plan joins its create. The row holds `key` (the name as read now), `project`, `expect: { name, released }` for an update, and a step `{ action: "create", fields }` (`POST /rest/api/2/version`) or `{ action: "update", id, fields }` (`PUT /rest/api/2/version/{id}`). A release sends `released: true`, `releaseDate` and `moveUnfixedIssuesTo`, the `self` URL of the target version.

`apply-plan.mjs` is the gate: it prints the summary and holds a digest, then `--confirm` applies. The allowlist, the digest and the profile age apply as for any plan. Before an update the runner reads the version and skips the row as drifted when its `name` or `released` differs from `expect`. A create whose name exists now is done with a note, and nothing is sent. The skill never deletes, archives or merges a version, and never edits the fix versions of issues. It reads `conventions.md` for the rules about version names and dates, and does not read `local.md`.

## Boundaries

The plugin never deletes an issue or a comment. The engine has no delete path. The plugin:

- never writes outside the allowlist;
- never applies without the developer's yes;
- never takes a transition id from anywhere but `discovered.json`;
- never fills a required transition field on its own;
- never logs time that the developer has not confirmed.

## Points it provides

- [`tracker`](../extension-points/contract/tracker.md): the operations `check`, `gather`, `bugs`, `start` and `handoff`.
