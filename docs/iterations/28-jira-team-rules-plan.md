# Iteration 28 — Jira plugin for a team's Jira rules: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `adf-jira` creates and links issues by a team's rules (priority, assignee, real Jira links), keeps the debt mirror grouped as much as possible, and manages project versions, all behind the two-phase plan gate.

**Architecture:** The profile gains link types and create-screen facts (`lib/discovered.mjs`). A new `lib/checks.mjs` refuses a plan whose link type or priority the profile does not allow, before render. `lib/apply.mjs` gets an idempotent create and link, a `descriptionBlock` step that rewrites only the script's part of a description, and a `version` step. `sync-debt` reads Jira read-only (`lib/debt-jira.mjs`) for group statuses, closed groups, candidates and mentions. A new `versions` skill and script write `version` plans. The skill texts carry the link table (`references/links.md`), the priority and assignee rules, and the layer order of `worklog`.

**Tech Stack:** Node 20+, standard library only, `node:test`; Jira Server REST v2 through `lib/client.mjs`; the in-memory Jira of `scripts/__tests__/fake-jira.mjs`.

**Spec:** `docs/iterations/28-jira-team-rules.md`

## Global Constraints

- English only in every artifact. Conventional Commits. No `Co-Authored-By` trailer and no tool credit in a commit or the pull request.
- Gate every commit on the tests: `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test && git add ... && git commit ...`, never `;`. Push after each commit. Never force-push, never amend.
- Generic only: no host project name, issue key or path in plugin code, tests or docs. Tests use `PROJ`.
- Every deterministic step is a script; the model only reasons. A model reply the flow reads is JSON a script checks.
- No package release in this iteration: `metadata.version` stays 0.22.0, no release commit, no tag. `adf-jira` goes to 0.7.0 with its entries under `## [Unreleased]` in `CHANGELOG.md` (the developer, 2026-12-07).
- Branch `feat/28-jira-team-rules`; one pull request into `main`.
- Trigger phrases in English, followed by "Triggers may be phrased in any language."
- Login placeholders are exactly `<JIRA_ASSIGNEE>`, `<JIRA_PM>`, `<JIRA_QA>`; the plan keeps them, `apply-plan.mjs` resolves them.
- Each task's commit updates `docs/guide/plugins/adf-jira.md` for what it changes; `check-guide.mjs` in `npm test` checks the coverage.
- No file of a host project changes.
- Subagents never commit; the controller commits and checks each commit for a forbidden trailer.

## Rulings on what the design leaves open

1. **A block start without its end.** `descriptionBlock` finds the `start` line but no later line matching `end`: the row is skipped as drifted ("the block's end line is missing; fix the description by hand"), nothing is sent. Appending would leave a second block beside a damaged one.
2. **A duplicate link** is a link of the same type name between the same two issues, in either direction. A rerun posts nothing.
3. **`check-groups` takes `--type`**, required when the grouping creates a group, so it can check the priority against the type's create screen, as `plan` does.
4. **Jira reads by key are one `GET /rest/api/2/issue/{key}` each.** A JQL `key in (...)` fails whole on one unknown key; a 404 here marks the key missing.
5. **Children of the debt epic** are read by `parent = <EPIC>`, or `(parent = <EPIC> OR "Epic Link" = <EPIC>)` when `facts.fieldMap` has `Epic Link`.

## Review Focus

1. A description a person edited so that the block's tail line is gone: the edit row is skipped as drifted and the description is not changed (Task 3 test `descriptionBlock: a start line without a later end line skips the row as drifted`).
2. A description with Windows line ends (`\r\n`): the block is found and replaced, and an equal result sends nothing (Task 3 test `descriptionBlock: finds the markers in a description with CRLF line ends`).
3. An entry title naming `(PROJ-12)`, `PROJ-12.` and a device model `ZZ-ABC12-52`: only `PROJ-12` is a mention (Task 4 test `mentions keep allowlisted keys next to punctuation and drop device-model tokens`).
4. A create plan interrupted after the create and before its link: the rerun creates nothing and posts the link (Task 3 test `skips the create step on a rerun when the row already has createdKey, and runs its later steps`).
5. `--epic` given while `config.debtEpic` names another key: refused with both keys named, nothing read (Task 4 test `takes the epic from --epic, falls back to config.debtEpic, and refuses two different keys`).

---

### Task 1: Profile — link types and create-screen facts

**Files:**
- Modify: `plugins/adf-jira/scripts/lib/discovered.mjs:117-158`
- Modify: `plugins/adf-jira/scripts/discover.mjs:40-60`
- Test: `plugins/adf-jira/scripts/__tests__/discovered.spec.mjs`, `plugins/adf-jira/scripts/__tests__/scripts.spec.mjs`

**Interfaces:**
- Produces: `discovered.json` gains `linkTypes: [{ id, name, inward, outward }]` and, on each `issueTypes[]` entry, `fields: string[]` (every create-screen field id) and `priorities: string[]` (names of `priority` allowed values; `[]` when the screen has no `priority`).

- [ ] **Step 1: Write the failing tests** in `discovered.spec.mjs` (extend the stub client with `GET /rest/api/2/issueLinkType` → `{ issueLinkTypes: [{ id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks', self: '…' }, { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to', self: '…' }] }`, and give one createmeta issue type a `priority` field with `allowedValues: [{ name: 'Major' }, { name: 'Minor' }]`):
  - `records the link types with their inward and outward texts` — `facts.linkTypes` deep-equals `[{ id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' }]`.
  - `records per issue type its create-screen fields and the allowed priorities, empty when the screen has none` — the type with `priority` has `priorities: ['Major', 'Minor']` and `fields` including `'priority'`; a type without it has `priorities: []`.
  - In `scripts.spec.mjs`: `discover.mjs prints the link types and whether each type takes a priority` — output has a line matching `/Link types: Blocks \(blocks \/ is blocked by\), Relates/` and a line matching `/Task: priority on the create screen \(Major, Minor\)/`.
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/discovered.spec.mjs plugins/adf-jira/scripts/__tests__/scripts.spec.mjs` — the new tests fail.
- [ ] **Step 3: Implement** in `discover`: read `GET /rest/api/2/issueLinkType` and map `issueLinkTypes` to `{ id, name, inward, outward }`; per issue type add `fields: Object.keys(it.fields)` and `priorities: (it.fields.priority?.allowedValues ?? []).map((v) => v.name)`. `discover.mjs` prints `Link types: <name> (<outward> / <inward>), …` and per type `<type>: priority on the create screen (<names>)` or `<type>: no priority on the create screen`. Update the guide page's profile section.
- [ ] **Step 4: Run** the same command — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): discover the issue link types and the create-screen priorities`.

### Task 2: The runner's plan checks and the plan model

**Files:**
- Create: `plugins/adf-jira/scripts/lib/checks.mjs`
- Modify: `plugins/adf-jira/scripts/apply-plan.mjs:48-53`, `plugins/adf-jira/scripts/lib/plan.mjs:8,36-56`
- Test: Create `plugins/adf-jira/scripts/__tests__/checks.spec.mjs`; modify `plan.spec.mjs`, `scripts.spec.mjs`

**Interfaces:**
- Consumes: Task 1's `facts.linkTypes`, `issueTypes[].fields`, `issueTypes[].priorities`.
- Produces:
  - `createScreen(facts, typeName) -> { fields: string[], priorities: string[] } | null` (null when the type or its `fields` is absent).
  - `priorityError(facts, { project, type, priority }) -> string | null` — null when `project !== facts.project?.key`, or the screen has no `priority` and none is set; else the reason.
  - `planCheckErrors(plan, facts) -> string[]` — link type errors, then priority errors of create rows.
  - `plan.mjs`: `NEW_KEY = '(new)'`; `OPERATIONS` adds `'link'` and `'version'`.

- [ ] **Step 1: Write the failing tests** in `checks.spec.mjs` (facts: `project: { key: 'PROJ' }`, `linkTypes: [{ name: 'Relates' }, { name: 'Blocks' }]`, `issueTypes: [{ name: 'Task', fields: ['summary', 'priority'], priorities: ['Major', 'Minor'] }, { name: 'Sub-task', fields: ['summary', 'parent'], priorities: [] }, { name: 'Bug' }]`):
  - `refuses a link type the profile does not list, naming the known ones` — `planCheckErrors` of a link step `Duplicate` returns one error matching `/link type "Duplicate" is not in discovered.json \(Relates, Blocks\)/`.
  - `refuses a link step when the profile has no link types` — facts without `linkTypes`: an error matching `/no link types; run \/adf-jira:setup/`.
  - `refuses a create row without a priority when its screen takes one` — `Task` row with no `priority`: an error matching `/Task takes a priority on its create screen/`.
  - `refuses a priority not allowed on the screen` — `priority: { name: 'Blocker' }`: an error matching `/Blocker is not one of Major, Minor/`.
  - `refuses a create row whose type has no screen fields in the profile, with the setup hint` — `Bug` row: an error matching `/run \/adf-jira:setup/`.
  - `does not check a row in another project than the discovered one` — `project: { key: 'OTHER' }`, no priority: `[]`.
  - `passes a create row of a type whose screen has no priority, with none set` — `Sub-task` row: `[]`.
  - In `plan.spec.mjs`: `reads (new) in a link step as the row project` — a `create` row of project `PROJ` with link `{ inwardIssue: '(new)', outwardIssue: 'PROJ-9' }` passes `assertAllowlist`; `admits the link and version operations` — `validatePlan` accepts both.
  - In `scripts.spec.mjs`: `apply-plan refuses a plan with an unknown link type before rendering and records no digest` — exit by throw matching `/Plan rejected: link type/`, the plan file has no `digest`.
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/checks.spec.mjs plugins/adf-jira/scripts/__tests__/plan.spec.mjs plugins/adf-jira/scripts/__tests__/scripts.spec.mjs` — fail.
- [ ] **Step 3: Implement** `lib/checks.mjs`; call `planCheckErrors` in `apply-plan.mjs` after the age check, throwing `Plan rejected: <errors joined by '; '>. Nothing was sent.`; in `assertAllowlist` skip a link key equal to `NEW_KEY` (it is the row's `project`). Guide: the runner's checks.
- [ ] **Step 4: Run** the same command — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): refuse a plan whose link type or priority the profile does not allow`.

### Task 3: The runner — idempotent create and link, the description block

**Files:**
- Modify: `plugins/adf-jira/scripts/lib/apply.mjs`, `plugins/adf-jira/scripts/lib/report.mjs:50-95`
- Test: `plugins/adf-jira/scripts/__tests__/apply.spec.mjs`, `report.spec.mjs`

**Interfaces:**
- Consumes: Task 2's `NEW_KEY`.
- Produces:
  - Step `{ descriptionBlock: { start: string, end: string, whole?: string, text: string } }` — `end` and `whole` are regular expressions; `end` is tested against one trimmed line, `whole` against `bodyLines(description)`.
  - `mergeBlock(description: string, block) -> { description: string } | { drift: string }` (exported, pure).
  - `applyPlan` admits operation `link`; a row whose only effect was an unchanged block counts in `outcome.unchanged` with `note: 'the description is already up to date; nothing was sent'`.

- [ ] **Step 1: Write the failing tests** in `apply.spec.mjs`. The existing link stubs gain `get: async () => ({ fields: { issuelinks: [] } })`.
  - `skips the create step on a rerun when the row already has createdKey, and runs its later steps` — row `{ createdKey: 'PROJ-999', state: 'failed', steps: [create, link (new) → PROJ-1] }`: no POST to `/rest/api/2/issue`; one POST to `/rest/api/2/issueLink` with `inwardIssue: { key: 'PROJ-999' }`.
  - `reads (new) in a link step as the key the create step recorded` — create returns `PROJ-999`; the link body's `inwardIssue.key` is `'PROJ-999'`.
  - `posts no link when one of the same type between the same two issues exists, and notes it` — `get` returns `issuelinks: [{ type: { name: 'Relates' }, inwardIssue: { key: 'PROJ-1' } }]` for a step `Relates` PROJ-999 → PROJ-1: no POST, row `done`, `note` matches `/already exists/`.
  - `descriptionBlock: replaces the whole description that matches whole` — description `Old title\nAnchors: a\nClass: debt\nMirrored from the technical debt tree: x\n`, `whole` = that shape: the PUT description equals `text`.
  - `descriptionBlock: replaces the part from start to end and keeps the text around it` — `Intro by a person\n\nh3. Technical debt\n* old\n\nMirrored from the technical debt tree debt: …\n\nOutro`: the PUT description is `Intro by a person\n\n<text>\n\nOutro`.
  - `descriptionBlock: appends the block after a blank line when no marker is found` — `Written by hand` → `Written by hand\n\n<text>`.
  - `descriptionBlock: sends nothing and counts the row unchanged when the result equals the description` — no PUT, `outcome.unchanged === 1`, `note` set.
  - `descriptionBlock: a start line without a later end line skips the row as drifted` — no PUT, `state: 'skipped-drift'`, `error` matches `/end line is missing/`.
  - `descriptionBlock: finds the markers in a description with CRLF line ends` — the same as the start-to-end case with `\r\n`; an equal result sends nothing.
  - `admits a link plan through the operation guard`.
  - In `report.spec.mjs`: `renders a descriptionBlock step as the block text and a (new) link with the row's summary`.
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/apply.spec.mjs plugins/adf-jira/scripts/__tests__/report.spec.mjs` — fail.
- [ ] **Step 3: Implement** in `lib/apply.mjs`: `SUPPORTED_OPERATIONS` adds `'link'`; `create` returns at once when `row.createdKey` is set; a link key `NEW_KEY` reads `row.createdKey` (throw `the row has no created issue yet` when absent); before posting, `GET /rest/api/2/issue/<inward>?fields=issuelinks` and return with the note when a link of the same type names the outward key on either side; `descriptionBlock` reads `?fields=description`, calls `mergeBlock`, and on `drift` marks the row `skipped-drift`. `mergeBlock` follows the design's order (whole, start-to-end, append) on lines with `\r` removed, and compares with `bodyLines`. `report.mjs` renders both. Guide: the runner's steps.
- [ ] **Step 4: Run** the same command — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): idempotent create and link steps, and a description block the script owns`.

### Task 4: `sync-debt state` reads Jira

**Files:**
- Create: `plugins/adf-jira/scripts/lib/debt-jira.mjs`
- Modify: `plugins/adf-jira/scripts/sync-debt.mjs` (async `main`, `loadContext`, `JiraClient`, flag `--epic`), `plugins/adf-jira/scripts/lib/tracker.mjs:145` (export `kindOf`), `plugins/adf-jira/scripts/__tests__/fake-jira.mjs` (search honours `parent = <KEY>` and returns each issue's full `fields`)
- Test: `plugins/adf-jira/scripts/__tests__/sync-debt.spec.mjs` (host writes `.claude/.env` with `JIRA_PAT=token-value`; deps add `home`, `processEnv: {}`, `fetch`)

**Interfaces:**
- Produces:
  - `debtEpic(values, config) -> string | null` in `sync-debt.mjs`: `--epic` wins, else `config.debtEpic`; both given and different throws `PlanRefusal` naming both.
  - `readIssue(client, key, fields) -> issue | null` (404 → null).
  - `groupIssues(client, state, { initial }) -> { groups: [{ key, entries, issue: { status, initial, done, summary, resolution } }], missing: [key] }`.
  - `readCandidates(client, { epic, facts, allowlist, held: Set<key>, initial }) -> [{ key, type, status, initial, summary, description, from: 'epic' | 'bug' }]`.
  - `mentionsOf(state, allowlist) -> { groups: { [key]: [key] }, entries: { [id]: [key] } }`.
  - `state` result adds `epic`, `missing`, `closed: [{ key, status, resolution, entries: [id] }]`, `candidates: { file, children, bugs, lines: [string] }`, `mentions`; each `groups[]` gains `issue`. The candidates file is `.adf/jira/sync-debt/candidates-<date>-<time>.json`: `{ version: 1, readAt, epic, candidates }`.

- [ ] **Step 1: Write the failing tests** (fake Jira: `PROJ-1` Epic; `PROJ-7` Opened; `PROJ-9` Resolved with `fields: { resolution: { name: 'Fixed' } }`; `PROJ-20` Sub-task under `PROJ-1`, Opened, held by no entry; `PROJ-21` Bug, In Progress; `PROJ-22` Bug, Closed; one title of the tree reads `Index parse duplicated again, see PROJ-21 (PROJ-7) and ZZ-ABC12-52.`):
  - `reads each group's issue: status, initial, done, summary; lists a key Jira does not know under missing` — a group `PROJ-404` ends in `missing`.
  - `reports a group whose issue is done under closed, with its resolution and entries` — `closed` deep-equals `[{ key: 'PROJ-9', status: 'Resolved', resolution: 'Fixed', entries: ['ui-01'] }]`.
  - `writes the open epic children and open bugs no entry holds to a candidates file and prints one line each` — the file lists `PROJ-20` (`from: 'epic'`) and `PROJ-21` (`from: 'bug'`), not `PROJ-22`; `candidates.lines` has `PROJ-20 Sub-task Opened <summary>`.
  - `mentions keep allowlisted keys next to punctuation and drop device-model tokens` — for that entry: `['PROJ-21']` when it belongs to group `PROJ-7` (own key left out), `['PROJ-21', 'PROJ-7']` when keyless.
  - `takes the epic from --epic, falls back to config.debtEpic, and refuses two different keys`.
  - `refuses an epic that is not of an epic type or does not exist`.
  - The existing state tests run against the fake and keep their assertions.
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/sync-debt.spec.mjs` — fail.
- [ ] **Step 3: Implement** `lib/debt-jira.mjs` and wire `state`: refuse without `discovered.json` (setup hint); check the epic (`kindOf(issuetype) === 'epic'`); children JQL per Ruling 5 with `statusCategory != Done`; bugs JQL `project in (<allowlist>) AND issuetype in (<bug types by kindOf>) AND statusCategory != Done ORDER BY key`, no limit; `held` is the tree's group keys; the mention pattern is `/\b[A-Z][A-Z0-9]*-\d+\b/g` kept when `projectOf` is in the allowlist; write the candidates file with `assertPlanIgnored`. `main` becomes `async`; the CLI block and the existing tests await it. Guide: `sync-debt state`, the debt epic in `conventions.md` passed as `--epic`, and `config.debtEpic` kept for compatibility only.
- [ ] **Step 4: Run** the same command — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): sync-debt state reads the group issues, the closed groups, the candidates and the mentions`.

### Task 5: `sync-debt check-groups` — joins to candidates, priority, justification, relates

**Files:**
- Modify: `plugins/adf-jira/scripts/lib/sync-debt.mjs:25,93-150`, `plugins/adf-jira/scripts/sync-debt.mjs` (`check-groups` takes `--type`, `--epic`)
- Test: `plugins/adf-jira/scripts/__tests__/sync-debt.spec.mjs`

**Interfaces:**
- Consumes: Task 2's `createScreen`, `priorityError`; Task 4's `groupIssues`, `readIssue`, `debtEpic`.
- Produces: `checkGrouping(state, grouping, ctx = {}) -> string[]`, `ctx = { named: Map<key, { status, initial, done, candidate } | null>, allowlist: string[], facts, type, project }`. `state.groups[].issue` (Task 4) decides a tree join. Create items accept `priority`, `justification`, `relates`; `JUSTIFICATION_LIMIT = 255`.

- [ ] **Step 1: Write the failing tests:**
  - `passes a join to an unclaimed candidate in the initial status` — join `PROJ-20`.
  - `refuses a join to an issue in work or closed, naming its status` — join `PROJ-21`: an error matching `/PROJ-21 is In Progress/`; a tree group whose issue is Resolved: the same with `Resolved`.
  - `refuses a join to an issue that is neither a candidate nor a tree group` — a Task in `Opened` with no epic parent.
  - `requires a priority from the screen's list when the type's screen takes one` — `--type Task` whose screen takes `priority`: missing and `Blocker` are each refused.
  - `refuses a justification of two lines or longer than 255 characters`.
  - `refuses a relates key outside the allowlist or unknown to Jira`.
  - `requires --type when the grouping creates a group`.
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/sync-debt.spec.mjs` — fail.
- [ ] **Step 3: Implement**: the script reads each join key that is no tree group and each `relates` key with `readIssue`; `candidate` is true when the issue's `parent` or Epic Link field is the epic, or its type is a bug type, and no entry holds it. `checkGrouping` keeps every current rule and adds the new ones. Guide: the grouping fields.
- [ ] **Step 4: Run** the same command — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): the debt grouping joins candidates and carries priority, justification and relates`.

### Task 6: `sync-debt plan` and `track` — create, edit and link plans

**Files:**
- Modify: `plugins/adf-jira/scripts/lib/sync-debt.mjs:157-276`, `plugins/adf-jira/scripts/lib/debt-description.mjs` (add `blockMarkers`; drop `rewritableShape` when nothing uses it), `plugins/adf-jira/scripts/sync-debt.mjs` (`plan` takes `--epic`, `--assignee`, `--relates`), `plugins/adf-jira/scripts/__tests__/fake-jira.mjs` (`POST /rest/api/2/issueLink` stores the link on both issues' `issuelinks`; `POST /rest/api/2/issue` creates an issue)
- Modify: `plugins/adf-jira/skills/sync-debt/SKILL.md` (Steps 0–5: `--epic` from `conventions.md`, candidates, closed and missing groups and what the developer does, the new grouping fields, `--assignee`, `--relates`, the link plan)
- Test: `plugins/adf-jira/scripts/__tests__/sync-debt.spec.mjs`

**Interfaces:**
- Consumes: Tasks 3–5.
- Produces:
  - `blockMarkers(template, { root }) -> { start, end, whole }`: `start` the first non-blank head line filled with `root`; `end` `^<pattern of the last non-blank tail line>$`; `whole` `PREVIOUS_SHAPE`. Refuses a template whose head or tail has no non-blank line.
  - `ASSIGNEES = ['<JIRA_PM>', '<JIRA_ASSIGNEE>', '<JIRA_QA>', 'none']`.
  - `buildPlans({ state, grouping, config, facts, template, type, attach, epic, assignee, relates = 'Relates', named }) -> { create, edit, link, waiting, preview }`; `link` is a plan of operation `link`, purpose `sync-debt`.
  - `trackResults` adds `linked: [key]` and reports a link plan's undone rows in `notApplied`; it writes nothing for them.

- [ ] **Step 1: Write the failing tests:**
  - `create rows carry priority, assignee and the justification line above the block, and link (new) to relates and mentions` — fields have `priority: { name: 'Minor' }`, `assignee: { name: '<JIRA_PM>' }`; the description starts `Priority: Minor (P3). Reason: …\n\nh3. Technical debt`; the steps after `create` are links `{ type: 'Relates', inwardIssue: '(new)', outwardIssue: K }` for the sorted union of `relates` and mentions.
  - `--assignee none leaves the assignee out; --assignee is required with a create; an unknown value is refused`.
  - `--relates names a link type the profile lacks: refused`.
  - `edit rows carry one descriptionBlock step and no body guard; a group in work or closed gets no row and a preview line`.
  - `a joined candidate gets an edit row whose block lists only the joining entries`.
  - `a link plan has one row per open group with mentions, none for a closed group`.
  - `refuses a host template without a non-blank head or tail`.
  - `an applied edit plan keeps a hand-written description above the block and the justification line` — `applyPlan` against the fake on an issue `Notes by a person\n\nPriority: Minor (P3). Reason: x\n\n<old block>`: only the block changes.
  - `track reports the rows of a link plan and writes nothing for them`.
  - The existing plan and track tests updated to the new rows (no `body`, `descriptionBlock` step).
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/sync-debt.spec.mjs` — fail.
- [ ] **Step 3: Implement** as the design's `plan` section and the interfaces above; `--relates` is checked against `facts.linkTypes` only when a link step is built. Update `skills/sync-debt/SKILL.md` and the guide.
- [ ] **Step 4: Run** the same command — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): sync-debt plans priority, assignee, a script-owned description block and Relates links`.

### Task 7: Skill texts — the link table, priority and assignee, setup, the layer order of `worklog`

**Files:**
- Create: `plugins/adf-jira/references/links.md`
- Modify: `plugins/adf-jira/skills/task/SKILL.md`, `epic/SKILL.md`, `bulk/SKILL.md`, `comment/SKILL.md`, `setup/SKILL.md`, `worklog/SKILL.md`; `docs/guide/plugins/adf-jira.md` (`sources:` adds `plugins/adf-jira/references/**`)
- Test: Create `plugins/adf-jira/scripts/__tests__/skills.spec.mjs`

**Interfaces:**
- Consumes: Task 2's checks (the skills write plans the runner accepts).
- Produces: `references/links.md` with the design's table, the rule "a relation is always a Jira link; a key in a comment never replaces it", the mapping to `discovered.json` `linkTypes` (ask and record in `conventions.md` when a name is missing), the resolution from `conventions.md`, and the direction rule (`inwardIssue` is the sentence's subject; the summary prints `A <outward> B`; read the first non-symmetric link back once).

- [ ] **Step 1: Write the failing tests** in `skills.spec.mjs`, each reading the files as text:
  - `task, epic, bulk, comment and sync-debt read the link table` — each `SKILL.md` contains `references/links.md`.
  - `task and epic set priority and assignee by conventions.md` — each plan example holds `"priority": { "name":` and the text names `conventions.md` for both.
  - `setup step 4 asks for the debt epic, the priority rule, the assignee of a new issue, the link mapping and the consolidation resolution`.
  - `worklog reads conventions.md before local.md, and local.md wins on a point both cover` — the index of `conventions.md` precedes the first `local.md` in the opening section, and the text contains `local.md` wins.
  - `setup states the layer order under its layer table`.
  - `every skill description ends its triggers with the any-language note`.
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/skills.spec.mjs` — fail.
- [ ] **Step 3: Write the texts.** `task`, `epic`: priority and assignee by `conventions.md`, the justification line when it asks, ask and record when it records none; the estimate stays the developer's. `bulk`, `comment`: links per `references/links.md`. `setup` step 4: the five questions; the layer order line. `worklog`: read `conventions.md` first, then `local.md` `## Worklog practice`; `local.md` wins; name an override once in the preview; Step 5 and Step 6 unchanged. Guide: the same points.
- [ ] **Step 4: Run** the same command — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): skills set real links, priority and assignee by team rules; worklog reads conventions.md first`.

### Task 8: Versions — skill, script and `version` step

**Files:**
- Create: `plugins/adf-jira/scripts/lib/versions.mjs`, `plugins/adf-jira/scripts/versions.mjs`, `plugins/adf-jira/skills/versions/SKILL.md`
- Modify: `plugins/adf-jira/scripts/lib/apply.mjs` (`version` step, `expect` drift), `plugins/adf-jira/scripts/lib/plan.mjs:12` (`PLAN_SKILLS` adds `'versions'`), `plugins/adf-jira/scripts/lib/report.mjs`, `plugins/adf-jira/scripts/__tests__/fake-jira.mjs` (`GET /rest/api/2/project/<KEY>/versions`, `POST /rest/api/2/version`, `GET` and `PUT /rest/api/2/version/<id>`), `plugins/adf-jira/.claude-plugin/plugin.json` (description names versions), `docs/guide/plugins/adf-jira.md` (`sources:` adds `plugins/adf-jira/skills/versions/**`; `/adf-jira:versions` in the skill list)
- Test: Create `plugins/adf-jira/scripts/__tests__/versions.spec.mjs`; modify `apply.spec.mjs`

**Interfaces:**
- Produces:
  - `checkChanges(intent, versions, allowlist) -> { errors: string[], rows: Row[] }`; `versions` as Jira returns them (`id`, `name`, `released`, `self`, dates).
  - Row: `{ key: <version name as read now, or the new name>, project, summary, expect?: { name, released }, steps: [{ version: { action: 'create', fields } | { action: 'update', id, fields } }], state: 'pending' }`. A create's fields hold `project: <KEY>`; a release adds `released: true`, `releaseDate`, `moveUnfixedIssuesTo: <target self>`.
  - `versions.mjs list [--project <KEY>]` → `{ ok, project, versions: [{ id, name, released, archived, startDate, releaseDate }] }`; `versions.mjs plan --file <changes.json>` → `{ ok, plan, rows, next }`, plan `{ version: 1, operation: 'version', purpose: 'versions', allowlist: [project], discoveredAt, rows }` under `.adf/jira/versions/`.

- [ ] **Step 1: Write the failing tests:**
  - `checks each change against the versions as earlier changes leave them: the design example passes` — versions now `1.1` (unreleased), `1.2`, the design's four changes give three rows (`1.3.0` create; `1.2` update with `name: '1.2.0'` and `releaseDate: '2027-04-16'`; `1.1` release).
  - `refuses a project outside the allowlist, a create of an existing name, a rename, dates or release of a missing name, a rename to an existing name, a release of a released version, and a moveUnfixedTo that is missing, released or created in this plan` — one error each, all listed.
  - `merges the changes to one version into one row with one step`.
  - `a release sends released true, releaseDate and moveUnfixedIssuesTo as the target's self`.
  - `refuses a date that is not YYYY-MM-DD`.
  - In `apply.spec.mjs`: `skips a version update as drifted when its name or released differ from expect`; `a create of a name that exists now is done with a note`; `admits a version plan through the operation guard`.
  - CLI: `versions.mjs list prints the project versions`; `versions.mjs plan writes a version plan under .adf/jira/versions/ and refuses an invalid intent with every error`.
- [ ] **Step 2: Run** `node --test plugins/adf-jira/scripts/__tests__/versions.spec.mjs plugins/adf-jira/scripts/__tests__/apply.spec.mjs` — fail.
- [ ] **Step 3: Implement.** `apply.mjs`: `SUPPORTED_OPERATIONS` adds `'version'`; a row with `expect` reads `GET /rest/api/2/version/<id>` first and is skipped as drifted on a different `name` or `released`; `create` reads the project's versions and is done with `note: 'the version already exists; nothing was sent'` when the name exists, else `POST /rest/api/2/version`; `update` sends `PUT /rest/api/2/version/<id>`. `report.mjs` renders `version create <name> in <KEY>` and `version update <name> in <KEY>` with the fields. `SKILL.md`: triggers ("create a version", "release the version", "rename the version", "set the release date") with the any-language note; preflight (`profile.mjs --skill versions`); read `conventions.md` for version rules only, not `local.md`; `list`, write `changes.json`, `plan`, render with `apply-plan.mjs`, `--confirm` on the developer's yes; never delete, archive or merge a version. Guide: the versions section.
- [ ] **Step 4: Run** the same command and `node --test plugins/adf-jira/scripts/__tests__/skills.spec.mjs` — pass.
- [ ] **Step 5: Commit** `feat(adf-jira): versions skill, create, rename, dates and release behind the plan gate`.

### Task 9: Roadmap, iteration record, review, pull request

**Files:**
- Modify: `docs/roadmap.md` (row 28 after row 27: `| 28 | Jira team rules | … Not released yet: ships with the next fixes | none |`), `docs/iterations/28-jira-team-rules.md` (a `## Result` section: what each of 1a–1d, 2, 3, 4 and 5 became, with the commits)

- [ ] **Step 1: Run** `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test` — all pass, `check-guide` and `check-release` ok.
- [ ] **Step 2: Grep for host names:** `git diff main --stat` and `git grep -n -i -E 'xnms|desteleng|promwad' -- plugins docs/guide` — no match.
- [ ] **Step 3: Write** the roadmap row and the `## Result` section.
- [ ] **Step 4: Commit** `docs(iterations): the result of iteration 28` with the test gate; push.
- [ ] **Step 5: Whole-branch review** by a fresh reviewer against the spec and this plan; fix what it confirms, each fix its own commit with the test gate.
- [ ] **Step 6: Open the pull request** into `main` with `gh pr create`: title `feat(adf-jira): team rules for links, priority, assignee, the debt mirror and versions`; body lists 1a–1d, 2, 3, 4, 5 and what a host sets after the next release; no tool credit.
