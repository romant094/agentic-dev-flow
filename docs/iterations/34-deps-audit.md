# Iteration 34 — Dependency audit

## Goal

A new command of the core, `/adf:deps-audit`, finds the known vulnerabilities in the project's
dependencies, plans their fixes, applies them and proves that the project still builds and passes
its tests. Scripts do the scan, the plan, the updates, the checks and the stop decision. A model
does only two judgements: the residual that scripts cannot close, and one verification of the
whole result. The developer rules on each residual finding.

## Intent

A colleague's tool, crAcken, checks an SBOM against OSV, GitHub Advisories and NVD, and adds the
CISA KEV list and the EPSS score. It was made first for firmware and hardware, and it stops at the
report: it does not plan or apply a fix, and it does not check that the project still works. ADF
needs the same detection for web software, and the rest of the path to a fixed, working project.

Settled with the developer (2026-12-14):

- Web projects only: npm, pnpm and yarn lock files. No C, C++ or firmware.
- Only known vulnerabilities in dependencies. Defects in the project's own code are not in scope.
- Run by hand first, as a pilot. A scheduled run comes later.
- Weight of a quick task: no proposal, specs or tasks; one change, one merge request.
- An own cycle that repeats until the result is final, with no model in the loop.
- Use the package manager that the project's lock file names.

## What exists (checked 2026-12-14, at 19fdab8)

- **Change schemas.** `schema/quick/schema.json` defines a change of one artifact, `quick.md`.
  `lib/preflight.mjs` refuses apply, verify and review for a quick change; archive accepts its
  `review.md` as the review gate.
- **The quick skill.** `skills/quick/SKILL.md`: `preflight.mjs`, `workspace.mjs suggest`,
  `propose.mjs create --schema quick`, `workspace.mjs provision`, `forge.mjs open`, `commit.mjs`,
  `review.mjs`, `ledger.mjs session --phase`, and the archive steps.
- **Settings.** `schema/settings.schema.json` (`additionalProperties: false`) has `checks`,
  `wholeSuiteCommand`, `worktreePreparation` and others. No key names a build command alone.
- **The install guard.** `adf-npm-workspaces` provisions a worktree's `node_modules` as symlinks
  into the main checkout's, and its PreToolUse hook blocks `npm install` and its kin in a linked
  worktree, because such a command rewrites the main checkout's dependencies.
- **Logs.** `runlog.mjs collect` packs the sessions and changes of a window into one archive.
- **Debt.** `contract/debt-format.md` defines the debt store; archive places the debt.
- **Metrics.** `lib/metrics.mjs` writes one record per change; a quick change is a group of its
  own in `/adf:retro`.

## Approaches

The scanner:

- **A. `osv-scanner` alone.** It scans every lock file, and its `fix` command resolves the whole
  graph. But `fix` is experimental and supports only `package-lock.json` (and Maven). The policy,
  the scope and the bisect stay ours.
- **B. All in Node.** Parse three lock-file formats, query OSV, KEV and EPSS. No binary, but the
  most error-prone part, detection, becomes ours.
- **C. Hybrid (chosen).** `osv-scanner` only scans and gives JSON. Node scripts do the rest. The
  project's package manager makes every update, so the lock file stays valid.

`npm audit` was not chosen: each manager has its own output, the only source is GHSA, and there
is no KEV or EPSS.

## Decisions

### D1. The gate policy

The cycle ends with success only when no finding of the gate is left. The policy follows CISA
BOD 22-01 (KEV), the remediation times of FedRAMP and PCI DSS 4.0 req. 6.3.3 (Critical and High
within 30 days, Medium 90, Low 180), CISA SSVC and EPSS (exploitation and reachability count, not
CVSS alone), and the OSV `MAL-*` entries (a malicious package runs at install, in dev too).

| Class | Scope | Action |
|---|---|---|
| In KEV | any | must close |
| Malicious package (`MAL-*`) | any | must remove or replace |
| Critical, High (CVSS ≥ 7.0) | runtime | must close |
| No CVSS score | runtime | treated as High |
| Medium, Low | runtime | close when a patch or minor update exists; else debt with a due date of 90 or 180 days |
| Not KEV, not `MAL-*` | dev | close when a patch or minor update exists; else report only |
| `not_affected` (VEX) | any | leaves the gate; the model gives the justification, the developer confirms |

The priority inside one class: KEV, then EPSS ≥ 0.1, then CVSS. A script computes the class and
the priority; no model decides them.

### D2. The runtime scope

`deps.runtimeScope` in the settings:

- `dependencies` (backend): runtime is what `dependencies` reaches in the lock file.
- `bundle` (frontend): runtime is the module list of the bundler's stats file (Vite, webpack),
  because a frontend often bundles `devDependencies`. The setting names the stats file and the
  command that writes it.

### D3. Records, not prose

Every step writes a JSON record under `adf/changes/<name>/deps/`. Each record has a schema in
`schema/deps/`, and the script that writes it checks it.

| File | Writer | Holds |
|---|---|---|
| `baseline.json` | `deps.mjs baseline` | the clean install, build and tests on the code before any update |
| `scan-r<N>.json` | `deps.mjs scan` | each finding: package, version, OSV id, aliases, scope, CVSS, KEV, EPSS, class, path |
| `plan-r<N>.json` | `deps.mjs plan` | each finding's fix: target version, kind (refresh, bump, parent, override, major, none), the parents to bump |
| `apply-r<N>.json` | `deps.mjs apply` | the batch, each step's exit code and log path, the bisect, the commit |
| `residual.json` | `deps.mjs residual-check` | the model's checked reply on the residual, merged by key |
| `decisions.json` | `deps.mjs decide` | the developer's ruling on each residual finding, merged by key, each with the run that carries it out |
| `apply-rulings-<N>.json` | `deps.mjs apply --rulings` | run N of the rulings: the good, code and bad rulings, the kind of each, the rescan round, the commit |
| `vex.json` | `deps.mjs report` | OpenVEX statements for the `not_affected` rulings |

`deps.md` is the change's one artifact: goal, scope and, at the end, the summary that
`deps.mjs report` renders from the records.

A `deps.mjs` command prints a short object, `{ ok, report, ...small fields, file }`
(`lib/deps/brief.mjs`): `report` is a few lines the session shows as they are, and `file` is the
record it wrote, relative to the root. The record stays on disk and is never printed: the pilot's
first scan printed about 20 KB.

### D4. The cycle

```text
check ─▶ branch, worktree, isolated install ─▶ baseline
  ─▶ [ scan ─▶ plan ─▶ apply ─▶ converge ]  repeat, scripts only
  ─▶ residual (one agent) ─▶ rulings (developer) ─▶ execute rulings
  ─▶ report, debt, commit ─▶ verify (one agent) ─▶ archive
```

1. **`check`.** `osv-scanner` on the PATH, one package manager, `wholeSuiteCommand`,
   `deps.buildCommand` and the registry's `debt.root` set. A missing command is proposed from
   `package.json`, and `debt.root` as `docs/tech-debt`. A commit refuses the main checkout, so
   the session asks for a missing value after `propose.mjs create`, and records it in the
   change's worktree with `settings.mjs set --commit` or `deps.mjs settings --commit`
   (`--debt-root` for the debt root); the commit goes to the change's branch. Either call
   refuses before it writes when the root is the main checkout; the session records a setting
   only after the provision. `check` reports `unpushed: true` when the integration branch holds
   commits that `origin/<integration>` does not. For a new change the session asks the developer
   to push before the change forks from the remote; without a push it offers the base `current`
   when that branch is not protected, else it stops. A missing tool gives its install command. Nothing
   is created before `check` passes. The package manager comes, in this order:
   1. from `deps.packageManager` in the settings;
   2. from the `packageManager` field of the root `package.json` (corepack);
   3. from the one lock file at the root (`package-lock.json` npm, `pnpm-lock.yaml` pnpm,
      `yarn.lock` yarn).

   With lock files of two managers and neither 1 nor 2, `check` asks the developer once and
   records the answer in `deps.packageManager`. A lock file of another manager is a finding of
   the report, `stale-lockfile`, with the advice to remove it; the scan reads only the chosen
   manager's lock file.
2. **The change.** The quick path: `preflight.mjs`, `workspace.mjs suggest`, `propose.mjs create
   --schema deps`, `forge.mjs open`.
3. **The isolated install.** See D5.
4. **`baseline`.** Build and the whole suite on the unchanged code. A failure stops the run: a
   broken project cannot tell its own failures from the updates'.
5. **`scan`.** `osv-scanner --format json` on the lock file, then KEV (the CISA JSON feed) and
   EPSS (the FIRST API) in one request each, then the scope, the class and the settings' rules.
6. **`plan`.** For the whole graph at once: the target, the lowest safe version: the lowest
   published release at or above the fix of every advisory of the site that no known advisory of
   the package affects (the registry's versions and the OSV API's advisories of the package, one
   query each per package and round, logged; the OSV query is a POST from Node's `fetch`, with no
   shell, and follows `next_page_token` up to 10 pages; each call stops after 30 s; on a failure,
   a timeout or more pages the lowest fix, with `targetCheck: "failed"` and the reason, and with
   no safe version the lowest fix with `targetCheck: "unsafe"`; a raised
   target records `lowestFix: { version, advisory }`, the advisory that sets the lowest fix, and
   `unsafeBy`, the advisories that hold the releases passed over); the OSV ranges are read as the
   OSV reference pseudocode reads them: events sorted by version, `limit` honored; the update
   kind; for a transitive package, `refresh`, then `parent` (each root ancestor from the
   lock file to the newest version in its major, from the registry), then an override
   (`overrides` for npm, `pnpm.overrides`, `resolutions` for yarn). The override key pins the
   vulnerable copy only: the bare name with one installed version (npm ignores `name@version`
   over an existing lock), `name@version` for pnpm, the parent key for npm and the lock
   descriptor for yarn with more versions; with no such key the site is `override-ambiguous`.
   Only the root `package.json` makes a dependency direct. A dependency that only a workspace
   member declares is transitive, and the audit edits no member manifest: an in-range fix comes
   through `refresh`, and npm 10.9.8 keeps a member's exact pin under an override, so a fix
   outside the member's range ends in the residual as `lock-unchanged` (a known limit, pinned by
   a test in `deps-plan.spec.mjs`).
   The `hold` and `exclude` rules apply here. A major update and a finding with no fix go to the
   residual after their `parent` round; they are never applied in the loop. A site that is no
   gate finding and has only a major fix or none is recorded under the plan's `skipped`: judged,
   with no update and no ruling.
7. **`apply`.** All patch and minor updates of the round in one batch, through the project's
   package manager; then the build and the whole suite. On a pass, one commit. On a failure, the
   script restores `package.json` and the lock file and bisects the batch: it halves the batch
   and runs the halves until it isolates each update that fails. A failing update goes to the
   residual with its log path. A bump keeps the declared range style and installs the target
   itself; another range that the target satisfies stays, and only the lock moves. After the
   batch the script reads the lock file, per site: the root's copy for a direct finding, and for a transitive one
   what each package that depended on the copy now resolves to. A site below the target is bad with
   `why: "lock unchanged"`. A failed registry check of a parent bump is recorded in the plan
   entry (`parentCheck`) and tried again in the next round.
8. **`converge`.** A new scan, compared with the last. The next step is `round` while the gate
   holds findings and the round closed at least one, or while a site of any class has a patch or
   minor fix that no plan judged (`untried`; a `skipped` site is judged), or while a site's
   registry or OSV check failed in the last plan (`recheck`; the next round asks again); `residual` when a round closed none, or at
   `deps.maxRounds` (default 5); `done` when the gate is clean, no such site is left and no
   residual is left. New findings that an update brought in enter the next `plan` like any
   other; `introduced` lists the new sites of every class.
9. **Residual.** `deps.mjs residual-input` writes one compact prompt from the records: each open
   finding, its plan entry, the text of every advisory of the site with its id (each cut at 2000
   characters, `cut` when it was), the changelog range of a major update, and the
   project's import sites of the package (a grep, run by the script). One read-only agent,
   `deps-residual`, replies in `schema/deps-residual.schema.json`: per finding, the breaking
   changes and the code they touch, whether the update needs code edits (`edits`, the agent's
   judgement), whether the vulnerable code is reachable, and the options with a recommendation.
   The prompt names the worktree root that the paths of the items are relative to. Options: `major` (update with code edits), `override`, `patch`
   (`patch-package` or the manager's own patch command), `fork`, `replace`, `not_affected`
   (with an OpenVEX justification when it is the recommendation), `debt`. The prompt holds only
   the open findings, and `residual.json` keeps the earlier judgments. `residual-check` checks the reply; an invalid reply
   goes back once with `errors`, and after a second refusal the findings go to the developer
   with no recommendation.
10. **Rulings.** One question per residual finding, with the agent's options. The developer
    rules. `decide` records each ruling and merges it into `decisions.json` by key: a later
    ruling replaces an earlier one for the same key only. A later `decide` asks only for the open
    findings: no ruling, a failed fix ruling, or a fix ruling whose update did not close the
    finding. `status`, `decide` and `report` read one function for what is open; a `debt` or
    `not_affected` ruling closes a gate finding for the gate count. A major update that needs a rebuild of the system is
    `debt` and is offered as its own `/adf:propose`.
11. **Execute the rulings.** The session writes the code edits that a ruling needs and commits
    them with `commit.mjs`. `deps.mjs apply --rulings` makes the update, the install, the build
    and the suite; a new `scan` proves each finding closed. Each run carries out only the fix
    rulings that the open state calls pending, records the kind it carried out per key, and writes its own `apply-rulings-<N>.json` (`decide` refuses while an update is staged); no record is
    deleted, and `report` reads every run. After each run, a new scan comes first, then
    `status` names the next step: a fix that ran and left its finding open goes back to the
    rulings on that scan. The session stages a `major` or `override` update when the residual
    reply sets `edits` true for its item, and `decide` then names `stage` before `apply
    --rulings`; files under the breaking changes alone are no reason.
12. **Report.** `deps.mjs report` renders the summary into `deps.md`, writes `vex.json`, and writes
    one debt entry per site, for a `debt` ruling or an open Medium or Low finding, at the worst
    class of the site's findings, with its due date; an entry due earlier supersedes the site's open one, and a `not_affected` site gets none.
    The reason of an open Medium or Low finding comes from the records: `not tried`, `tried,
    <why>`, `no fix`, `major only` (also for a site the last plan judged `none` or `major`) or
    `registry check failed` (its last plan could not ask the registry or OSV). The store title
    separates the ids with ", " and puts the reason after " — ". A
    parent bump's reason names the parents' moves, and a broken update names its apply record in
    the change, never a log path, which the archive does not keep. The report writes each entry to the debt store itself (block
    `deps`, the due date in the `Due` column, idempotent on a re-run) and resolves its ledger
    record as `tech-debt` at the store id; with no `debt.root` it refuses and names the route. The
    Summary lists the same debt entries the report prints. `deps.mjs commit` then commits
    `deps.md`, the records and the debt store, before the review, so the review sees them. The
    review record names `/adf:deps-audit <name>` as the next step.
13. **Verify.** See D7.
14. **End.** The archive preflight (`preflight.mjs --phase archive`) and the archive steps of the
    quick path, as the archive instruction states them; the session names `/adf:land` only when the
    archive report names it. After the reviewed commit, only `review.md`
    is committed, so the archive's check passes; a flow test drives the whole order through
    that check. An archive refusal stops the session: it is not a resume point.

### D5. The install in a worktree

A provisioned worktree's `node_modules` links into the main checkout, so an install there would
rewrite the main checkout. For a change of schema `deps`, `deps.mjs isolate` removes the
worktree's linked `node_modules` (of the root and of each workspace) and runs a clean install from
the lock file (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`). Every later
install runs inside `deps.mjs`, never from the session's Bash. The guard of `adf-npm-workspaces`
stays as it is for the session. A test proves that the main checkout's `node_modules` does not
change.

### D6. Logs

- The JSON records hold the state and the decisions, and are committed.
- Each command that a script runs (`osv-scanner`, install, build, tests) writes its full stdout
  and stderr to `adf/changes/<name>/deps/logs/r<N>-<step>.log`. The record holds the log path,
  the exit code and the last 40 lines of a failure. The logs are not committed: `/adf:init`
  writes the `.gitignore` line `adf/changes/*/deps/logs/`, and `/adf:update` now adds every
  ignore line the flow needs and the project lacks. `runlog.mjs collect` packs the logs.
- `ledger.mjs session` records the phases `deps-scan`, `deps-fix`, `deps-residual`,
  `deps-decide`, `deps-verify` and `end`. A resume starts at the first open phase and the last
  record `r<N>`.

### D7. Verification by one agent

After the last scan, the change runs the review stage's one round, as a quick change does.
Archive requires a PASS `review.md`, so the verification is that round, not a second mechanism.
`deps.mjs review-context` adds a section to the reviewer's payload: each updated package with the
version the lock file holds (the planned target too when it differs, and the parents of a parent
bump), the changelog range of each updated package (from, to, and the repository URL from the
installed `package.json` when there is one; nothing is fetched), each update record with its
commit, the whole suite (and the build, when one ran) that passed after it (their logs) and the lock changes its
commit made beyond the packages it names, the lock-file changes that no plan entry names and no
update commit made (npm, pnpm and yarn locks), and what to check: behaviour that
changed with no test that covers it (such as a new default), code edits of a major update that
look incomplete, and unplanned dependency changes. It also states that the lock file is in the
review's scope, though the review filter leaves it out of the diff, and that a dependency update
whose build and whole suite passed after it needs no new test unless the change edited code. The findings use the existing review schema; a
blocking finding goes back to the session to fix, then `deps.mjs tests` runs the build and the
suite again. A finding whose fix changes a version or an override goes back to the rulings and
`apply --rulings`, because only `deps.mjs` installs; `report` and `commit` then run again before
the record is assembled. The route takes only a site that is still a gate finding of the last
scan, since `decide` rules only on those; a finding about a site the audit closed goes to the
developer's ruling in the review. This round always runs.

### D8. Settings

A new key `deps` in `schema/settings.schema.json`. `/adf:init` asks for it in a new project;
`/adf:deps-audit` proposes the missing values at `check`.

```json
"deps": {
  "packageManager": null,
  "buildCommand": "npm run build",
  "runtimeScope": "dependencies",
  "bundleStats": null,
  "maxRounds": 5,
  "hold": [{ "package": "react", "maxMajor": 18, "reason": "the move to 19 is its own change" }],
  "exclude": [{ "package": "legacy-lib", "reason": "...", "until": "2027-03-01" }],
  "accept": [{ "id": "GHSA-xxxx-xxxx-xxxx", "reason": "not_affected: ...", "until": "2027-03-01" }]
}
```

The tests run with `wholeSuiteCommand`, not the affected tests: an update can break any part.
Each `exclude` and `accept` entry needs `reason` and `until`. After `until` the script shows the
finding again, and a `check` warns of the expired entries.

### D9. Failures

| Case | Behaviour |
|---|---|
| No `osv-scanner` or no lock file of the chosen manager | `check` refuses before the branch; the report gives the fix |
| Lock files of two managers, no `packageManager` | `check` asks once and records `deps.packageManager`; the other lock file is a `stale-lockfile` finding |
| Baseline build or suite fails | stop; the report names the log |
| OSV unreachable | stop |
| KEV or EPSS unreachable | one retry; then the findings get `enrichment: "missing"`, and the priority uses CVSS alone |
| Install fails after an update | restore `package.json` and the lock file, bisect |
| Agent reply invalid twice | the findings go to the developer with no recommendation |
| Session stops | resume from the ledger and the last `r<N>` record |

## Non-goals

- Defects in the project's own code (SAST).
- C, C++, firmware, container images and vendored code.
- An SBOM upload to an outside service. A CycloneDX SBOM export can come later.
- The scheduled run. The skill stays headless-safe so that a later iteration can schedule it.
- The CRA part of crAcken: deadlines and incident reports.

## Depends on

- `osv-scanner` v2 on the developer's PATH (installed by the developer; `check` gives the command).
- Network access to `api.osv.dev`, the CISA KEV feed and `api.first.org` (EPSS).
- The quick path (iteration 20) as it is now.

## Steps

1. Schema `deps`: `schema/deps/schema.json`, the template and the instruction of `deps.md`, and
   `preflight.mjs` refuses apply, verify and review for it, as for quick.
2. Settings key `deps`, its defaults, `renderSettings`, and the init question.
3. `deps.mjs check`, `isolate` and `baseline`, with the log writer.
4. `deps.mjs scan`: the `osv-scanner` adapter, KEV, EPSS, scope (both modes), class and rules.
5. `deps.mjs plan`: fixed versions, update kind, parent or override per manager.
6. `deps.mjs apply` with the batch, the restore and the bisect; `converge`.
7. `residual-input`, `residual-check`, `decide`, `apply --rulings`, and the agent `deps-residual`.
8. The review round of a `deps` change with the dependency context.
9. `report`: `deps.md` summary, `vex.json`, debt entries; metrics group `deps` in `/adf:retro`.
10. `skills/deps-audit/SKILL.md`, the Codex runtime map, the guide page, the roadmap row.
11. Tests for each operation on fixtures (lock files of the three managers, `osv-scanner`
    output, KEV and EPSS replies, stubbed package manager and commands), the isolation test,
    the schema tests of both agent replies, and parity.
