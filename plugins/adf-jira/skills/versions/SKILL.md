---
name: versions
description: Use to manage the versions of a Jira project — create a version, rename it, set its start or release date, or release it and move its unresolved issues to another version. Reads the versions now, checks the changes by script, shows the plan and applies it only after confirmation. Never deletes, archives or merges a version. Triggers on "create a version", "release the version", "rename the version", "set the release date". Triggers may be phrased in any language.
---
In a runtime that does not substitute them: `${CLAUDE_PLUGIN_ROOT}` is the directory two levels above this file's directory, and `$ARGUMENTS` is the text the developer wrote after this skill's name.

# Jira Versions

Changes the versions of one Jira project: create, rename, dates and release. The scripts check
every change; you only turn the developer's words into the changes file.

## Step 0 — preflight

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/profile.mjs" --skill versions
```

`discovered.json` must exist and be fresh. Missing → send the developer to `/adf-jira:setup`.
`profile.stale` true → offer to refresh, since `apply-plan.mjs` refuses a stale plan anyway.
When `plans.ignored` is false, stop and ask the developer to run `/adf:init`, or to add
`.adf/jira/` to `.gitignore`.

Read `conventions.md` in the profile directory for the rules it records about versions (names,
dates). Do not read `local.md`: versions are a team matter, and no personal layer applies.
When `conventions.md` records no rule, do not invent one.

## Step 1 — read the versions

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/versions.mjs" list [--project <KEY>]
```

It prints `{ ok, project, versions: [{ id, name, released, archived, startDate, releaseDate }] }`
and changes nothing. The project defaults to the default project of the env; a project outside the
allowlist is refused. Show the developer the versions that matter to the request.

## Step 2 — write the changes file

Write `changes.json` in the versions plans directory (`plans.dir`, which `profile.mjs --skill versions` prints), from the developer's words:

```json
{
  "version": 1,
  "project": "<PROJECT>",
  "changes": [
    { "create": { "name": "1.3.0", "startDate": "2027-04-17", "releaseDate": "2027-08-17" } },
    { "rename": { "name": "1.2", "to": "1.2.0" } },
    { "dates": { "name": "1.2.0", "releaseDate": "2027-04-16" } },
    { "release": { "name": "1.1", "date": "2026-12-15", "moveUnfixedTo": "1.2.0" } }
  ]
}
```

- Dates are `YYYY-MM-DD`. Never guess a date: ask.
- Changes apply in order, each against the versions the earlier ones leave. The changes to one
  version merge into one request.
- `moveUnfixedTo` names a version that exists now and is not released. A version made in this plan
  does not count: create it in an earlier plan first.
- `release` moves unresolved issues only when `moveUnfixedTo` is given. When the developer says
  nothing about unresolved issues, ask where they go.

## Step 3 — plan

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/versions.mjs" plan --file <changes.json>
```

It reads the versions again and checks all changes. On `ok: false` it prints every error at
once. Show them, fix the changes file with the developer and run it again. On `ok: true` it writes a
plan of operation `version` under `.adf/jira/versions/` and prints the path.

## Step 4 — render, then confirm

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/apply-plan.mjs" <plan-path>
```

It prints the summary and exits without applying. Show it to the developer. Apply only after
their yes:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/apply-plan.mjs" <plan-path> --confirm
```

Before an update the runner reads the version. When its name or release state differs from the
plan, the row is skipped as drifted and nothing is sent: run the skill again for a new plan. A
create of a name that now exists is done with a note. A rerun skips the rows already done.

After the apply, run `list` again and report what changed.

## What this skill never does

- Delete, archive or merge a version.
- Edit the fix versions of issues.
- Read `local.md`.
- Apply without the developer's yes.
