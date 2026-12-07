---
name: sync-debt
description: Use when the ADF technical debt tree and its Jira epic need to be brought back into agreement — after entries are added, merged or reworded, or when asked to check whether the epic still mirrors the tree. Triggers on "sync the tech debt", "mirror the debt to Jira", "update the tech debt epic". Triggers may be phrased in any language.
---
In a runtime that does not substitute them: `${CLAUDE_PLUGIN_ROOT}` is the directory two levels above this file's directory, and `$ARGUMENTS` is the text the developer wrote after this skill's name.


# Sync the technical debt tree to Jira

The ADF core's debt tree (the registry's `debt.root`) is the source of truth. Jira mirrors it,
one way. **One Jira issue mirrors a group of related debt entries**, and every entry of the
group holds the issue's key in its `Tracker` cell. Nothing in this skill ever writes an entry's
content from Jira — the only thing that travels back is the issue key, into the entry's
`Tracker` cell.

Every deterministic step is `scripts/sync-debt.mjs`, one JSON result each; the tree is read and
written only through the core's debt CLI, which that script runs for you. To look at the tree
yourself, read it the same way, never by hand:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/core-debt.mjs" list --kind debt
```

`state`, `check-groups` and `plan` read Jira, read-only: each group's issue, the open issues no
entry holds, and the issue keys the entries name. Only `apply-plan.mjs --confirm` writes to
Jira, on the developer's yes. Your decision is the grouping and its fields: which keyless entry
joins which group or candidate, which entries form a new group (with its priority, its
justification line and the issues it relates to), and which wait. **Group the debt as much as
possible.**

## Step 0 — preflight

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/profile.mjs" --skill sync-debt
```

- `discovered.json` must exist and be under 7 days old. Missing or stale: `/adf-jira:setup`.
- `config.statuses.initial` names the status a new issue starts in. Without it, no group is
  edited: ask the developer, take the name from `conventions.md`, and set it in the config.
- `plans.ignored` false: stop and ask the developer to run `/adf:init`, or to add `.adf/jira/`
  to `.gitignore`.

Read `conventions.md` in the profile directory. It records the team rules that this skill
gives to the scripts:

| Rule in `conventions.md` | Given as |
|---|---|
| The key of the debt epic | `--epic <KEY>` to `state`, `check-groups` and `plan` |
| The issue type of a child of the debt epic | `--type <issue type>` to `check-groups` and `plan` |
| How a child attaches to its epic: `parent`, or the `Epic Link` field (see `/adf-jira:epic`, Step 1) | `--attach parent` or `--attach epic-link` to `plan` |
| The assignee of a new issue: `<JIRA_PM>`, `<JIRA_ASSIGNEE>`, `<JIRA_QA>` or none | `--assignee` to `plan` |
| The priority rule at creation, and the justification line | `priority` and `justification` of each new group (Step 2) |
| The Jira link type of "same topic" | `--relates <link type>` to `plan`, when it is not `Relates` |

The link types and their direction follow `${CLAUDE_PLUGIN_ROOT}/references/links.md`.

When `conventions.md` records no rule for one of these, ask the developer and record the answer
there. `config.debtEpic` is kept for compatibility only: `--epic` wins, and two different keys
are refused with both named.

## Step 1 — the state of the tree and of Jira

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sync-debt.mjs" state --epic <KEY>
```

The script refuses an epic outside the allowlist, one Jira does not know, and one that is not
of an epic type. The result:

- `groups`: each key with its entries and its `issue` (`status`, `initial`, `done`, `summary`,
  `resolution`).
- `keyless`: the entries not mirrored yet, each with `related`: the groups and the other keyless
  entries it shares a block, a sub-block or an anchor file with.
- `candidates`: the open children of the debt epic and the open bugs that no entry holds.
  `candidates.lines` prints one line each (key, type, status, summary); `children` and `bugs`
  count them. `candidates.file` holds each one with its key, type, status, `initial`, summary
  and description: read it for a candidate you consider for a join.
- `mentions`: per group and per keyless entry, the issue keys its titles name, in the
  allowlist. The plan links them (Step 3); do not copy them into the grouping.
- `closed`: the groups whose issue is done, each with `status`, `resolution` and `entries`.
- `missing`: the group keys that Jira does not know. `foreign`: the group keys outside the
  allowlist, never read.

**A closed or missing group.** The run never acts on it. Tell the developer the two ways out,
and act on neither:

1. Remove the group's entries through the core:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/core-debt.mjs" remove --id <id>`. An entry that is
   still needed is added again keyless (`core-debt.mjs add`), and the next run files it.
2. Reopen the issue.

An empty `keyless` list means the run only refreshes the blocks and the links of the groups
(Step 3).

## Step 2 — decide the grouping

Decide each keyless entry once. Write the decision to a file under `plans.dir`:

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
  "wait": [{ "entry": "ui-02", "reason": "the cause may be the grid library; its owner decides first" }]
}
```

- **Group as much as possible.** When an issue already exists for an entry, the entry joins it.
  Prefer a join over a new issue, and a new group of several entries over one issue per entry.
- **A join** names a group of the tree or a candidate, and only while its issue is in
  `statuses.initial` (`issue.initial` in `groups`, `initial` in the candidates file). An issue
  in work or closed takes no new entry: the entry forms a new group or waits. An issue that a
  person wrote may take a join: the person's description is kept above the block that the
  script owns.
- **Related** means one unit of work a tester checks once: the same block or sub-block, shared
  anchors or files, the same subject. `related` is a hint, never the decision: a shared block
  alone does not make two entries one piece of work. For a candidate, read its summary and
  description.
- A `summary` is a trimmed, backtick-free paraphrase of what the group fixes, at most 255
  characters. The description is not yours: the script renders it from the template.
- `priority`: write it by the rule that `conventions.md` records. It is required when the create
  screen of `--type` has a priority, and it is one of that screen's values.
- `justification`: one line of at most 255 characters, written by the rule that
  `conventions.md` records, when it asks for one. The script puts it above the block of the new
  issue's description.
- `relates`: the keys of existing issues that the new group relates to by subject, in the
  allowlist. The keys that its entries' titles name are linked already; do not repeat them.
- `wait` keeps an entry keyless this run, with the reason. An empty `Tracker` cell still means
  "not mirrored yet", never "do not mirror": use `wait` for a decision the developer must make,
  not as a way to skip filing. An entry too vague to word as a task is still filed, as a task
  to find out what it is. A record that is not work, an accepted decision or a firmware fact,
  is not a debt entry: say so, and do not file it.
- Class does not gate mirroring: `defect`, `debt` and `decision` are all filed.

Check it:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sync-debt.mjs" check-groups --file <grouping.json> --type <issue type> --epic <KEY>
```

`ok` false: fix each line of `errors` and check again. It refuses an unknown or already tracked
id, an entry decided twice or not at all, a join to a key that is neither a group nor a
candidate, a join to an issue in work or closed (named with its status), a missing or unknown
priority, a justification that is not one line or is too long, a `relates` key outside the
allowlist or unknown to Jira, and a malformed item. `--type` is required when the grouping
creates a group.

## Step 3 — build the plans

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sync-debt.mjs" plan --file <grouping.json> --type <issue type> --attach parent|epic-link --assignee '<JIRA_PM>'|'<JIRA_ASSIGNEE>'|'<JIRA_QA>'|none --epic <KEY> [--relates <link type>]
```

`--type`, `--attach` and `--assignee` come from `conventions.md`. They are required only when
the grouping files a new group. Quote a placeholder in the shell. `--relates` is `Relates` by
default; the script checks it against the link types of `discovered.json` when a plan has a
link. The script reads Jira as `check-groups` does, and writes up to three plans under
`plans.dir`:

- **create**: one row per new group, a child of the debt epic. Its fields carry the `priority`,
  the assignee (`none`: no assignee field) and the description: the `justification` line, a
  blank line, then the block rendered from the template. No estimate: that is the developer's
  decision. After the create, a `Relates` link from the new issue to each key in `relates` and
  in its entries' `mentions`. A mentioned key that Jira does not know gets no link, and
  `preview` names it with the entries whose titles name it.
- **edit**: one row per group whose issue is in `statuses.initial`, joined candidates included.
  One `descriptionBlock` step rewrites only the block that the template marks, rendered from the
  group's entries and its joins. The block of a joined candidate lists only its joining entries.
  A description that a person wrote stays above the block, and the justification line of an
  issue that sync-debt created stays too. A description of the previous one-entry template (the
  entry's title, its `Anchors:` and `Class:` lines, and the `Mirrored from the technical debt
  tree:` footer) is replaced whole by the block. A description that has the first line of the
  block but not its last line is skipped as drifted: fix it by hand. A row is sent only while
  the issue is in the initial status, and only when the block differs. A group in work, closed,
  missing or outside the allowlist gets no row; `preview` names it with its status or reason.
- **link**: one row per open issue (initial or in work) of an existing group, with a `Relates`
  link to each key that its entries' `mentions` name. A closed issue gets none. A link that
  exists already is not posted again.

The description template is `templates/debt.md`; `config.debtTemplate` names a host file that
replaces it. Its first non-blank line above the entries block and its last non-blank line below
it mark the block: a template without them is refused, and so is a template whose last line
another of its lines can render as. It lists each entry with its id, title,
anchors and class: since ids are never reallocated, an id in the body can go stale but never
point at other work.

## Step 4 — show, then apply on the developer's yes

Show `preview`. Then render each plan that the script wrote (create, edit, link):

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/apply-plan.mjs" <plan>.json            # render
node "${CLAUDE_PLUGIN_ROOT}/scripts/apply-plan.mjs" <plan>.json --confirm  # apply
```

Apply a plan with `--confirm` only on the developer's yes for that plan. The developer may change
the grouping here, for example file an entry as a new group now rather than join it to a group
whose issue may move on: then go back to Step 2.

## Step 5 — write the keys back, in the same run

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/sync-debt.mjs" track --plan <create plan> --plan <edit plan> --plan <link plan>
```

Give it each plan that Step 3 wrote. It writes the key of every applied create and edit row into
its entries through the core's `track`, and runs the core's `check`. Only applied rows count: a
create writes its new key into its entries, a join writes the group's key into the joining
entries. `createdUnfinished` lists a create row that made its issue and then failed a later
step (a link): its entries get the new key all the same, so no later run files the group
again. Run `apply-plan.mjs --confirm` on that plan again to post the missing links; the create
is not sent twice. `linked` lists the issues of the applied link rows; a link row writes nothing
to the tree. `waiting` lists the joining entries of a group whose row was skipped: the issue left the
initial status, or its description lost the last line of the block. They stay keyless and wait
for a new group, the next run's decision. `notApplied` lists the rows the apply did not finish,
link rows included: run `apply-plan.mjs --confirm` again, then `track` again.

**Skipping this step is the one failure that compounds**: a run that files issues and does not
write their keys files them again next time.

Commit the tree edit. Then report: created, updated, unchanged, linked, the created issues
whose links failed, the entries that wait and why, the groups left untouched and why, and the
closed and missing groups with the two ways out.

## What this skill does not do

- It does not act on a closed or missing group: the developer removes its entries through the
  core or reopens its issue (Step 1).
- It never closes a candidate, never edits a candidate that no entry joins, and never backfills
  a candidate into the tree.
- It does not write entry content from Jira, in any direction, for any reason.
- It does not edit the tree except through the core's `track`, and never moves an entry from
  one key to another.
- It does not close issues. Closure is a developer decision and goes through `/adf-jira:bulk`
  with the resolution `conventions.md` names; the change workflow's `/adf:land` hands a group's
  issue to the tester once no entry of the group remains.
