# Iteration 28 — Jira plugin for a team's Jira rules

## Goal

Make `adf-jira` follow a team's Jira rules when it creates and links issues, and keep the debt
mirror grouped. One `adf-jira` release ships:

1. `sync-debt` fixes: priority, assignee and a justification line at creation (1a); the open
   issues the tree does not know, for the grouping (1b); the groups whose issue is closed,
   reported (1c); `Relates` links to the issue keys an entry names (1d).
2. Jira issue links: the link types discovered into the profile, a default link table for the
   skills, and a runner check of each link type before apply.
3. Priority and assignee in the create request of `task`, `epic` and `sync-debt`.
4. Jira project versions: create, rename, dates, release with the unresolved issues moved.
5. Item 5: `worklog` reads `conventions.md` first, then `local.md`, which may override a team
   rule (see Item 5).

## Intent

The input is the Jira reorganization plan of the origin project (stage D, approved 2026-12-02)
and its `sync-debt` dry run of 2026-12-04: 56 new issues for 173 entries, 17 entries joined to
11 issues, 3 waiting, 89 edit rows, nothing sent. The plan's rules belong to the project: the
plugin reads them from the project's `conventions.md` and config, and holds no project value.
The link table is the one exception: it is a default for every project, by the developer's
decision in the plan.

The main idea of the debt mirror, by the developer (2026-12-04): **group the debt as much as
possible.** When an issue already exists for an entry, the entry joins it.

## Settled by the developer (2026-12-04)

- A join is allowed to any issue that is not taken into work: the issue is in
  `statuses.initial`. That includes an issue a person wrote by hand. Its description may be
  extended and rewritten.
- Derived from it by the designer: an issue taken into work (open, not in the initial status)
  or closed takes no new entry. The developer decides on the entries of a closed issue (1c).

## What exists (checked 2026-12-04 at `f97acfa`)

- `scripts/sync-debt.mjs` and `lib/sync-debt.mjs`: `state`, `check-groups`, `plan`, `track`.
  Nothing calls Jira. `checkGrouping` refuses a join to a key that no entry holds. A create row
  carries project, issue type, summary, description, `parent` or `Epic Link`, and `reporter`
  when required (`createFields`). An edit row carries `from: statuses.initial` and
  `body.shape`; `lib/apply.mjs` skips it as drifted when the description does not match the
  template's shape, so a joining entry waits.
- `lib/debt-description.mjs`: the template has a head, an entries block and a tail;
  `debtShape` and `PREVIOUS_SHAPE` give the rewritable shapes.
- `lib/apply.mjs` `runStep` runs `create`, `worklog`, `comment`, `transitionId`, `fields` and
  `link` steps. No skill writes a `link` step. A row's steps rerun from the first after a
  failure. `lib/plan.mjs` `assertAllowlist` reads `projectOf` of each link key.
- `lib/discovered.mjs` `discover` records per issue type only `requiredFields`. It reads
  createmeta with `expand=projects.issuetypes.fields`, so every create-screen field and its
  allowed values are already in the reply. Link types are not read.
- `lib/tracker.mjs` `kindOf` tells a bug issue type; `bugs` reads open bugs by
  `statusCategory != Done`.
- `skills/task` and `skills/epic` plans set `assignee: <JIRA_ASSIGNEE>` and no priority.
- `skills/worklog/SKILL.md` reads `local.md` only.
- No version operation exists.

## Design

### Profile: link types and create-screen fields

`discover` adds:

- `linkTypes: [{ id, name, inward, outward }]` from `GET /rest/api/2/issueLinkType`;
- per issue type, `fields` (every create-screen field id) and `priorities` (the allowed
  values of `priority` on that screen, names; empty when the screen has no `priority`).

`discover.mjs` prints the link types and, per type, whether the create screen takes a priority.

### Plan runner

`apply-plan.mjs`, before render and before apply, refuses the whole plan when:

- a `link` step names a type that is not a `name` in `facts.linkTypes`, or the plan has a
  `link` step and the profile has no `linkTypes` (refresh with `/adf-jira:setup`);
- a create row's issue type has `priority` on its create screen and the row sets none, or sets
  a value not in that type's `priorities`. A profile without `fields` for the type is refused
  the same way, with the setup hint. The check covers rows in the discovered project
  (`facts.project.key`), as `requiredFields` does today. A row in another allowlisted project
  has no screen data and is not checked. `check-groups` follows the same rule.

`lib/apply.mjs`:

- A rerun skips a `create` step when the row already has `createdKey`. A later step of the same
  row reads `(new)` in a link as `createdKey`. `assertAllowlist` reads `(new)` as the row's
  `project`.
- A `link` step reads the issue's links first and sends nothing when a link of the same type
  between the same two issues exists (`note`). A rerun posts no second link.
- A new step `descriptionBlock: { start, end, whole, text }`, for a description that has a part
  the script owns. At apply it reads the description and builds the new one:
  1. `whole` (a regular expression over `bodyLines`) matches: the new description is `text`;
  2. a line equal to `start`, then a later line matching `end`: that part is replaced by
     `text`, and the text before and after it is kept;
  3. else `text` is added at the end, after a blank line.

  When the result equals the description (`bodyLines`), nothing is sent and the row is done
  with a note, as today. The row keeps its `from` guard.
- New plan operations `link` and `version` (below).

### The link table (item 2)

A new file `references/links.md`, read by `task`, `epic`, `bulk`, `comment` and `sync-debt`:

| Situation | Link |
|---|---|
| A blocks B | `Blocks`; priority unchanged |
| A repeats B | `Duplicate`; A closes with the project's consolidation resolution |
| A's work is covered by B, or was fixed in B | `Relates`; A closes with the project's consolidation resolution; the comment names B and the commit |
| Same topic, follow-up | `Relates` |
| Child of an epic | `parent` only, no link |

- A relation is always a Jira link. An issue key in a comment never replaces a link; a comment
  may name the key in addition.
- Each name maps to a type in `discovered.json` `linkTypes`. With no type of that name, the
  skill asks the developer and records the mapping in `conventions.md`.
- The resolution comes from `conventions.md`. The plugin names none.
- Direction: `inwardIssue` is the issue the sentence starts with ("A blocks B": inward A,
  outward B). The plan summary prints `A <outward text> B`. The first non-symmetric link on an
  instance is read back once to confirm the direction.

### Priority and assignee at creation (item 3)

- `task` and `epic`: the plan sets `priority: { name }` and the assignee by the rules
  `conventions.md` records. When `conventions.md` asks for a justification line, the
  description carries it. When `conventions.md` records no rule, the skill asks and records the
  answer there. The estimate stays the developer's decision.
- `setup` step 4 asks for: the priority rule at creation and the justification line; the
  assignee of a new issue (one of the login placeholders, or none); the link type mapping; the
  consolidation resolution; the debt epic's key.
- `sync-debt`: see 1a.

### `sync-debt`

`state`, `check-groups` and `plan` now read Jira, read-only, with the env of the plugin. `track`
stays offline.

**The debt epic lives in `conventions.md`.** Settled by the developer (2026-12-07): the epic
is a team fact, recorded with the other team rules. The skill reads its key there and passes
it as `--epic <KEY>` to `state` and `plan`, as it passes `--type` and `--attach`. When
`conventions.md` records none, the skill asks and records it there; `setup` step 4 asks for it
too. The script checks the key: an issue key in the allowlist, and (`state` reads Jira) an
issue of an epic type that exists. Designer's call: `config.debtEpic` stays accepted, so a host
that set it does not break; `--epic` wins, and both given with different keys is refused with
both named. The guide marks `config.debtEpic` as kept for compatibility only.

**`state` adds:**

- per group, its issue: `status`, `initial` (in `statuses.initial`), `done` (status category
  done), `summary`; a group key Jira does not know is listed in `missing`;
- `closed` (1c): each group whose issue is done: `{ key, status, resolution, entries }`. The
  run never acts on them, and this release adds no tool for it. The developer either removes
  the entries through the core (`core-debt.mjs remove --id <id>`; an entry still needed is
  added again, keyless, and the next run files it) or reopens the issue. The skill says so.
  `missing` is handled the same way;
- `candidates` (1b): the open children of the debt epic that no entry holds, and the open issues
  of the bug types (`kindOf`) in the allowlisted projects that no entry holds. Each with key,
  type, status, `initial`, summary and description. No limit: `state` writes them to a file
  under `.adf/jira/sync-debt/` and prints its path, the counts and one line per candidate
  (key, type, status, summary). `check-groups` and `plan` read only the keys the grouping
  names;
- `mentions` (1d): per group and per keyless entry, the issue keys its titles name. A key
  counts only when its project is in the allowlist (a device model like `ZZ-ABC12-52` is not a
  key). The group's own key is left out.

**The grouping** gains fields:

```json
{
  "version": 1,
  "join": [{ "key": "PROJ-12", "entries": ["snmp-03"] }],
  "create": [{
    "summary": "Session pool leaks connections on reconnect",
    "entries": ["snmp-04", "snmp-05"],
    "priority": "Minor",
    "justification": "Priority: Minor (P3). Reason: a leak under reconnect storms only.",
    "relates": ["PROJ-40"]
  }],
  "wait": [{ "entry": "ui-02", "reason": "..." }]
}
```

`check-groups` checks:

- a join key is a tree group or a candidate, and its issue is in `statuses.initial`. A key in
  work or closed is refused with its status: the entry forms a new group or waits;
- `priority` is required when the create screen of `--type` has `priority`, and is one of its
  `priorities`;
- `justification` is optional, one line, at most 255 characters;
- `relates` keys are in the allowlist and exist in Jira.

The model writes the priority and the justification by the rule `conventions.md` records.

**`plan`** takes `--assignee <JIRA_PM>|<JIRA_ASSIGNEE>|<JIRA_QA>|none` (required when a group is
created, like `--type` and `--attach`) and `--relates <link type name>` (default `Relates`,
checked against `linkTypes`). It writes up to three plans:

- **create**: one row per new group. Fields: as today, plus `priority`, `assignee` (none: the
  field is left out) and a description of the justification line, a blank line, then the
  template's block. Link steps after the create: a `Relates` link from `(new)` to each key in
  `relates` and in its entries' `mentions`.
- **edit**: one row per group whose issue is in `statuses.initial`, joined candidates
  included. One `descriptionBlock` step: `start` is the template's first head line, `end` the
  pattern of its last tail line, `whole` the previous one-entry shape, `text` the block
  rendered from the group's entries. A description a person wrote stays above the block. The
  justification line of an issue sync-debt created stays, since it is outside the block. A
  group in work or closed gets no row; the preview names it.
- **link**: one row per open issue (initial or in work) of an existing group, with a link step
  to each key its entries' `mentions` name. A closed issue gets none.

The template must have a non-blank head and tail: they mark the block. A host template without
them is refused with that reason. The `body.shape` guard is dropped from sync-debt's edit rows.

**`track`** accepts the link plan and reports its rows; it writes nothing for them.

### Versions (item 4)

A new skill `/adf-jira:versions` and script `versions.mjs`:

- `versions.mjs list [--project <KEY>]`: the project's versions (id, name, released, archived,
  start and release dates).
- `versions.mjs plan --file <changes.json>`: the developer's changes against the versions read
  now. It writes a plan of operation `version` under `.adf/jira/versions/`.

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

- The script refuses: a project outside the allowlist; a create of a name that exists; a rename,
  dates or release of a name that does not exist; a rename to a name that exists; a release of a
  released version; `moveUnfixedTo` naming a version that does not exist now or is released
  (create it in an earlier plan first).
- Each change is checked against the versions as the earlier changes leave them, so the
  example above passes.
- A row is one version, and the changes to it merge into one request: `key` the version
  name, `project`, `expect: { name, released }` as read now, one
  `version` step: `{ action: "create", fields }` (`POST /rest/api/2/version`) or
  `{ action: "update", id, fields }` (`PUT /rest/api/2/version/{id}`). A release sends
  `released: true`, `releaseDate` and `moveUnfixedIssuesTo` (the target version's `self`).
- Apply reads the version before an update and skips the row as drifted when its name or
  `released` differs from `expect`. A create whose name exists now is done with a note.
- The gate is `apply-plan.mjs`: render, `--confirm`, allowlist, digest, profile age.
- The skill reads `conventions.md` only for rules it records about versions (names, dates).
  It does not read `local.md`. Agreed by the developer (2026-12-07).

## Approaches (the designer's calls)

- **Where priority and assignee come from.** Picked: the model writes the priority per issue
  by the rule in `conventions.md`, checked by script against the create screen; the assignee
  is a CLI flag for `sync-debt`, as `--type` and `--attach` are. Rejected: registry config
  keys for priority and assignee. A priority is a judgement per issue, and a rule table in the
  config is the deferred "plugin flexibility" work.
- **How a justification and a human's text survive a re-render.** Picked: the script owns one
  block of the description and keeps the rest. It also gives the developer's join rule for
  issues written by hand. Rejected: a carry token resolved at apply (more machinery for one
  line); the justification as a comment (the plan asks for the description).
- **Versions.** Picked: a skill and a script of their own. Rejected: an operation of `bulk`,
  whose rows are issues moved along workflow paths.
- **Jira reads in `sync-debt`.** Picked: each command reads what it needs. Rejected: a state
  snapshot file read by later commands, which needs its own staleness rules.

## Item 5: layer order in `worklog`

Found: `worklog` reads `local.md` only. The rule "no time on tech-debt issues" was a personal
rule in a developer's `local.md`, and the team now logs that time. Neither the skill nor its
scripts (`profile.mjs`, `apply-plan.mjs`) skip tech-debt issues, so with the rule gone from
`local.md` `worklog` logs time on them like on any other issue. No rule goes to
`conventions.md` for this.

Settled by the developer (2026-12-07): when `conventions.md` has a rule, it comes first; then
`local.md`, which may override that rule. This holds for `worklog`, the one skill that reads
`local.md`. A wider rule for every skill was considered and withdrawn by the developer the same
day.

- `worklog` reads `conventions.md` in full first (`profile.mjs` prints both paths), then
  `local.md` under `## Worklog practice`. On a point both cover, `local.md` wins. Where both
  are silent, Step 1 applies (ask, record in `local.md`).
- Designer's call: when an override in `local.md` decides an entry, the preview names it once
  ("local.md overrides the team rule on …"), so the run stays transparent.
- Step 5 and Step 6 stay: the skill records answers in `local.md` only and promotes nothing to
  `conventions.md` unless the developer says a rule is team-wide.
- `setup` states the order under its layer table: `conventions.md` first, `local.md` may
  override a team rule for this developer. The other skills read `conventions.md` only and do
  not change.

## What the host must set to use the release

- `/adf-jira:setup` again: `discovered.json` gets `linkTypes`, `fields` and `priorities`, and
  step 4 asks for the rules below.
- `conventions.md`: the debt epic's key; the priority rule at creation (the table, the debt
  rule, the justification line); the assignee of a new issue; the link type names when they
  differ from the table; the consolidation resolution for a duplicate as well.

## Non-goals

- Project tables of priorities and statuses for all skills (deferred).
- A scheduled sync and grooming run (deferred).
- An estimate or a Fix Version at creation.
- Closing an issue from `sync-debt`.
- Any change to the host project.

## Release

`adf-jira` goes to 0.7.0, with its entries under `## [Unreleased]` in `CHANGELOG.md`. The
package version stays 0.22.0: settled by the developer (2026-12-07), more issues get fixed
first, and one package release carries them all, with its release commit and tag. The work
goes on the branch `feat/28-jira-team-rules` and a pull request. The guide page
`docs/guide/plugins/adf-jira.md` and the roadmap change with the code.

## Left to the builder

- The order of the steps, the test split, and the names of helpers.
- The wording of refusals and previews.
- The read-back of the first non-symmetric link.

## Result

Built on the branch `feat/28-jira-team-rules`. Nothing is released.

### What each item became

- **1a, priority, assignee and a justification line at creation.** `sync-debt plan` takes
  `--assignee`. A new group carries a priority checked against the create screen, an optional
  justification line, and a description of that line plus the template's block. Commits
  `49e672d`, `7292a67`, `4ee95c6`.
- **1b, the issues the tree does not know.** `state` lists the candidates: the open children of
  the debt epic and the open bugs that no entry holds. It writes them to a file under
  `.adf/jira/sync-debt/`. A candidate in the initial status takes a join. Commits `36100d9`,
  `a9ece48`, `49e672d`, `320cc6c`.
- **1c, closed groups.** `state` reports the groups whose issue is closed, missing or outside
  the allowlist. The run acts on none of them. Commits `36100d9`, `a9ece48`.
- **1d, `Relates` links.** `state` lists the issue keys that entries name. `plan` writes the
  links in the create plan and in a new link plan. `track` accepts the link plan. Commits
  `36100d9`, `7292a67`.
- **2, link types and the link table.** `discover` records the link types and, per issue type,
  the create-screen fields and priorities. The runner refuses an unknown link type or a wrong
  priority. A create step and a link step run once on a rerun. A description block step
  replaces only the part the script owns. `references/links.md` holds the default table.
  Commits `cc6c289`, `b8553e0`, `f4fb37e`, `3a2f22e`, `bbcc2e0`.
- **3, priority and assignee in `task` and `epic`.** Both skills set them by the rules in
  `conventions.md` and ask when no rule exists. `setup` asks for the new rules. Commit
  `bbcc2e0`.
- **4, versions.** The new `versions` skill and `versions.mjs` list versions and plan create,
  rename, dates and release. The runner applies them behind the plan gate. Commits `a822cb0`,
  `56de615`.
- **5, `worklog` layer order.** The skill reads `conventions.md` first. `local.md` may override
  a team rule, and the preview names an override. `setup` states the order. Commit `bbcc2e0`.

### What a host sets after the next release

1. Run `/adf-jira:setup` again, to refresh `discovered.json`.
   A host template named by `config.debtTemplate` needs a non-blank line above and a non-blank line
   below the entries block, and a unique last line, or `plan` refuses it.
2. In `conventions.md`, record:
   - the debt epic key;
   - the priority rule and the justification line;
   - the assignee of a new issue;
   - the link names that differ from the table;
   - the consolidation resolution, for a duplicate too.

`config.debtEpic` stays accepted for compatibility.

### Decided during the build

The plan's five rulings:

- A description block with a start line and no end line is skipped as drifted, and the message
  says to fix the description by hand. Appending would leave a second block.
- A duplicate link is a link of the same type between the same two issues, in either direction.
  A rerun posts nothing.
- `check-groups` takes `--type`, so it checks the priority against the create screen as `plan`
  does.
- A Jira read by key is one request per issue. A 404 marks the key missing.
- The children of the debt epic are read by `parent`, or by `Epic Link` when the instance has
  that field.

Rulings made during the build:

- A link type in a plan step is a plain string, not an object.
- A join to an issue that is neither a tree group nor a candidate is refused.
- A created issue is never filed twice: `track` writes its key to the entries when a later step
  failed.
- `plan` builds no link to a key Jira does not know, and the preview names the key.
- A version plan refuses a `moveUnfixedTo` target that a plan release closes, and a rename to
  any name a version holds now.
- A version change with an unknown field is refused, not dropped.
