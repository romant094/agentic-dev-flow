<!-- sources:
- plugins/adf/skills/deps-audit/**
- plugins/adf/scripts/deps.mjs
- plugins/adf/scripts/lib/deps/**
- plugins/adf/schema/deps/**
- plugins/adf/schema/deps-residual.schema.json
- plugins/adf/schema/prompts/deps-residual.md
-->

# /adf:deps-audit

`/adf:deps-audit` finds the known vulnerabilities in the project's dependencies and fixes them. It scans the lock file, updates in batches until the gate is clean, asks you about the rest and ends in one merge request. For the quick path that it follows, see [/adf:quick](quick.md).

## When to use it

Use it for a web project with an npm, pnpm or yarn lock file. Run it by hand. It audits only known vulnerabilities in dependencies. It does not look for defects in the project's own code.

It is not for C, C++, firmware, container images or vendored code.

## What it needs

- `osv-scanner` version 2 on your PATH. When it is missing, `check` gives the install command.
- Network access to `api.osv.dev`, to the CISA KEV feed (`www.cisa.gov`) and to the EPSS API (`api.first.org`). `plan` asks the OSV API from Node itself, with no other tool.
- One package manager, with its lock file at the root. Yarn classic (v1) is not supported: use npm, pnpm or Yarn Berry. The package manager comes from `deps.packageManager` in the settings, then from the `packageManager` field of the root `package.json`, then from the one lock file at the root. With lock files of two managers and neither setting, the command asks you once and records the answer. A lock file of another manager is reported as `stale-lockfile`.
- The commands `wholeSuiteCommand` and `deps.buildCommand`. When one is missing, the command proposes it from `package.json` and records it after your yes. When `package.json` has no test script, or only the one `npm init` writes, the command asks you for it.
- The registry's `debt.root`, the directory of the debt store, because the report writes the due-dated debt there. When it is missing, the command proposes `docs/tech-debt`, and `report` refuses until it is set.

The command checks the tools and the package manager before it makes a branch. A commit refuses the main checkout, so it asks for a missing setting after it makes and provisions the change's worktree, and records each answer there with `--commit`: the commit goes to the change's branch and its merge request. `deps.mjs settings --commit` and `settings.mjs set --commit` refuse before they write anything when the root is the main checkout. When your integration branch holds commits that its remote does not, `check` reports `unpushed: true`. For a new change, the command asks you to push first, because the change forks from the remote branch. Without a push, it offers the base `current` when your current branch is not protected, and otherwise stops.

## The gate

The gate holds the findings that the run must close. A script computes the class of each finding. No model decides it.

| Class | Scope | Action |
|---|---|---|
| In KEV | any | must close |
| Malicious package (`MAL-*`) | any | must remove or replace |
| Critical or High (CVSS 7.0 or more) | runtime | must close |
| No CVSS score | runtime | treated as High |
| Medium | runtime | closed when a patch or minor update exists; else debt, due in 90 days |
| Low | runtime | closed when a patch or minor update exists; else debt, due in 180 days |
| Not KEV, not `MAL-*` | dev | closed when a patch or minor update exists; else reported only |
| A gate finding you rule `debt` | any | debt, due in 30 days |
| `not_affected` (VEX) | any | leaves the gate; the model gives the justification, and you confirm it |

The runtime scope is set by `deps.runtimeScope`. With `dependencies`, runtime is what the lock file reaches from `dependencies`; with pnpm, of every workspace package. With `bundle`, runtime is the module list of the bundler's stats file.

Inside one class, the order is KEV, then EPSS of 0.1 or more, then CVSS.

## The loop

The command makes a branch and a worktree as `/adf:quick` does, writes `deps.md` and opens a Draft merge request. It removes the worktree's linked `node_modules` and runs a clean install, so no update writes into the main checkout. Then it runs the baseline: the build and the whole suite on the unchanged code. When the baseline fails, the run stops, because a broken project cannot tell its failures from the updates'.

Then scripts repeat one round until the result is final:

1. `scan` reads the lock file with `osv-scanner`, adds KEV and EPSS, and computes the class and the gate of each finding.
2. `plan` gives each finding a fix: `refresh`, `bump`, `parent`, `override`, `major` or `none`. The `hold` and `exclude` settings apply here. The target of a site is the lowest safe version: the lowest published release that is at or above the fix of every advisory of the site and that no known advisory of the package affects. The registry gives the published versions, and the OSV API (`POST https://api.osv.dev/v1/query`, the package and its ecosystem) gives every advisory of the package, once per package and round, each logged as `r<n>-versions-<name>` and `r<n>-osv-<name>`. The OSV log holds each request and its answer. Each call stops after 30 seconds. An OSV answer with a `next_page_token` has more pages: the plan asks for them, up to 10 pages. The plan reads an OSV range as the OSV reference pseudocode does: its events sorted by version, and a `limit` honored. So a bump never lands on a version that another advisory holds: lodash 4.17.15 goes to 4.18.1, not to 4.18.0, which GHSA-f23m-r3pf-42rh affects. A target raised so records `lowestFix` (the lowest fix and the advisory that sets it) and `unsafeBy` (the advisories that hold the releases passed over), and the plan report names them. A safe version only in a higher major makes the entry `major`. When the registry or OSV cannot be asked, a call times out, or OSV gives more than 10 pages, the target is the lowest fix, and the entry records `targetCheck: "failed"` with the reason and its log. When no published version is safe, the target is the lowest fix too, and the entry records `targetCheck: "unsafe"`: that is an answer, not a failure. A site that is no gate finding and has only a major fix or none needs no update and no ruling: the plan record lists it under `skipped`. A finding is direct when the root `package.json` names the package and the lock file installs that version at the top level; a nested old copy of a root dependency is transitive. A dependency that only a workspace member declares is transitive too: the audit updates no member's `package.json`. An in-range fix reaches it through `refresh`. A fix outside the member's range needs an edit of the member's `package.json`: npm 10.9.8 keeps a member's exact pin under an override, so the finding goes to the residual as `lock-unchanged`, and you rule on it. A transitive finding goes `refresh`, then `parent`, then `override`; a fix in a higher major goes `parent`, then `major`. `parent` bumps each root dependency that leads to the finding (read from the lock file) to the newest version in its own major, which the registry gives; the plan skips it when no such version exists. When the registry cannot be asked (offline, an error), the entry records `parentCheck: "failed"` with the command and its log, and the next round asks again before the override. An override pins the vulnerable copy only:
   - With one installed version of the package, npm and yarn take the bare name, `"<name>": "<target>"`. npm ignores a `"<name>@<version>"` key over an existing lock file.
   - pnpm takes `"<name>@<version>"`, which moves only that copy.
   - With two or more installed versions, npm takes the key of each parent, `"<parent>@<version>": { "<name>": "<target>" }`, and yarn takes the lock descriptor of the copy, `"<name>@npm:<range>"`. When no key can pin the copy alone (the root or a workspace member depends on it), the override goes to the residual.
3. `apply` runs the updates of the round in one batch through the project's package manager, then the build and the whole suite. A bump keeps the declared range style: an exact pin stays exact, a caret stays a caret, a tilde stays a tilde, and the lock file gets the planned target. Any other range (`>=1.0.0`, `1.x`, `*`) stays as it is when the target satisfies it, and only the lock file moves; else it becomes `^<target>`. On a failure it restores `package.json` and the lock file, and bisects the batch to find each update that fails. Then it reads the lock file: an update is good only when the installed version at its site is the target or newer. For a direct finding, the site is the copy the root depends on; a transitive copy of the same version is its own site. For a transitive finding, the lock no longer holds the version, and each package that depended on that copy now gets the target or newer, or is gone. Copies of the package that belong to other findings do not count. Any other update is bad, `lock unchanged`. Its edits never reach the commit: the files go back to the start of the batch, and the good updates run again alone. It commits the good updates.
4. A new `scan`, and `converge` compares it with the last. The next step is `round`, `residual` or `done`.

A round continues while the gate holds findings and the last round closed at least one, or while a `refresh` or a `parent` left its finding open: the next round tries the next kind. It continues too, while rounds remain, for a site of any class whose registry or OSV check failed in the last plan (`targetCheck` or `parentCheck` `failed`), skipped or not: the next round asks again, and `converge` lists such sites as `recheck`. It continues too while a site of any class in the last scan has a patch or minor fix that no plan of the audit judged, because the policy closes a Medium, Low or dev finding when such an update exists; `converge` lists those sites as `untried`. It stops for the residual after `deps.maxRounds` rounds. A finding that an update brought in enters the next plan; `converge` lists the new sites of every class as `introduced`. With `done`, the residual and the rulings are skipped.

## The residual and the rulings

The residual is every gate finding that the last scan still holds: a major update, a finding with no fixed version, an update that failed the tests, a loop update still open at the end of the loop, and a finding that an update brought in after the last plan. `residual-input`, `decide`, `report` and `status` read the same list.

One read-only agent, `deps-residual`, judges the residual. A script writes its prompt: each finding, its plan entry, the text of every advisory of the site with its id (each cut at 2000 characters, and marked when cut), the changelog range of a major update and the places in the project that import the package. The prompt names the worktree root, and the paths in the items are relative to it. The agent replies in `schema/deps-residual.schema.json`: whether the vulnerable code is reachable, what a major update breaks, whether the update needs code edits (`edits`), the options and one recommendation. A script checks the reply. An invalid reply goes back once. After a second refusal, you rule with no recommendation.

You rule on each item, one question each. The options are `major`, `override`, `patch`, `fork`, `replace`, `not_affected` and `debt`. The recommendation comes first. A major update that needs a rebuild of the system is `debt`, and it can be its own [/adf:propose](propose.md).

A `major` ruling is for a direct dependency: a major update of a transitive package would add it as a new direct dependency, so the options for it are `override` with the major target, or `replace` or `fork` of its parent. An `override` is for a transitive package, because npm refuses an override of a direct one.

The session writes the code of each `patch`, `fork` and `replace` ruling and commits it. Then `apply --rulings` builds and tests, makes the updates, reads the lock file as `apply` does, and a new scan shows whether each finding is closed. A `major` or `override` update that needs code edits is staged: `deps.mjs stage` makes the update and runs no build, the session edits the code and commits nothing, and `apply --rulings` builds and tests the working tree and commits the update with the edits. On a failure, or when the lock file shows that the staged update changed nothing, nothing is committed and the tree stays as it is for the session to fix; `deps.mjs unstage` drops the staged update. The session stages a `major` or `override` update when the agent sets `edits` true for its item, and `decide` then names `stage` before `apply --rulings`. Files under the breaking changes alone are no reason to stage. After each run, a new scan comes first; then `deps.mjs status` names the next step. Rulings whose update failed, and a fix that ran but left its finding in the scan, go back to the rulings on that scan. A gate finding that is still open goes back to the rulings once. After that, you rule `debt`.

The rulings are history. A later `decide` asks only for the findings that are open: no ruling yet, a fix ruling whose update failed, or a fix ruling whose update did not close the finding. It merges into `decisions.json` by key, so a later ruling replaces an earlier one for the same key only. The agent judges only the open findings, and `residual.json` keeps its earlier judgments. `decide` refuses while an update is staged: run `apply --rulings` or `unstage` first. Each `apply --rulings` run carries out only the fix rulings that the open state calls pending (no run carried them out yet), records the kind it carried out for each key, writes its own `apply-rulings-<n>.json` and deletes no record. A `debt` or `not_affected` ruling needs no run, so `decide` then names `deps.mjs status` and not `apply --rulings`.

`status`, `decide` and `report` read one function for what is open. A `debt` or `not_affected` ruling closes a gate finding for the gate count. The agent gives a `justification` when it recommends `not_affected`; a `not_affected` option that it does not recommend needs none.

## The records and the logs

Each step writes one JSON record under `adf/changes/<name>/deps/`. A `deps.mjs` command prints a short JSON object: `ok`, a `report` of a few lines to show as it is, a few small fields and `file`, the path of the record it wrote. The record stays on disk and is never printed.

| File | Holds |
|---|---|
| `baseline.json` | The build and the suite before any update. |
| `scan-r<n>.json` | Each finding: package, version, advisory, scope, CVSS, KEV, EPSS, class and gate. |
| `plan-r<n>.json` | The fix of each finding, and under `skipped` the sites that are no gate finding and have only a major fix or none. |
| `apply-r<n>.json` | The batch, the good and the bad updates, the commit. |
| `converge-r<n>.json` | The decision after round `n`: `next`, the open and closed gate findings, the new sites of every class, and the sites with an untried patch or minor fix. |
| `residual.json` | The checked reply of the agent. |
| `decisions.json` | Your rulings, merged by key; each holds the run that carries it out. |
| `apply-rulings-<n>.json` | Run `n` of `apply --rulings`: the good, the code and the bad rulings, the kind of each, the commit. |
| `vex.json` | OpenVEX statements for the `not_affected` rulings. |

The full output of each command that a script runs goes to `adf/changes/<name>/deps/logs/`. The flow ignores the logs, and `/adf:init` and `/adf:update` add the ignore line. A record holds the log path, the exit code and the last lines of a failure.

After the loop and the rulings, `report` writes the policy and the summary into `deps.md` and the debt into the debt store, and `deps.mjs commit` commits `deps.md`, the records and the debt store. The review comes after them and sees them, so only the review record follows the reviewed commit, and the archive's check passes. The whole suite and the build run once more. Then the change has one review round, as in [/adf:quick](quick.md), and the reviewer gets the dependency context: each updated package with the version that the lock file holds (and the planned target when it differs), the parents of a parent bump, the changelog range of each package (from, to, and the repository URL from its installed `package.json` when one is there; no network), each update with its commit, the whole suite (and the build, when the project has a build command) that passed after it with their logs, and the lock changes its commit made beyond the packages it names, and the lock changes that no plan entry names and no update commit made. The lock file is in the review's scope, though the review filter leaves it out of the diff. A dependency update whose build and whole suite passed after it needs no new test unless the change edited code. A review finding whose fix changes a version or an override goes back to the rulings and their run, because only `deps.mjs` installs; then `report` and the commit run again. This route takes only a site that is still a gate finding of the last scan, because `decide` rules only on those. For a site the audit closed, you rule on the finding in the review instead.

The summary's closed list names the installed versions, and its "Broken updates" section names each update that broke the build or the suite, gate or not, with its target, what broke, its log and whether the site is still open. A site that a `patch`, `fork` or `replace` ruling closed, and a site that no plan named, show with the kind that the run carried out; a package that the lock still holds at the old version shows as "still at <version>". It writes `vex.json` and one debt entry per site, for a `debt` ruling or an open Medium or Low runtime finding, at the worst class of the site's findings, with a due date. The reason of an open Medium or Low finding says what the records show: `not tried`, `tried, <what happened>`, `no fix` or `major only`. A site that the last plan judged `none` or `major` gets `no fix` or `major only`. A site whose last plan could not ask the registry or OSV gets `registry check failed`, with its plan record, never `major only`. A parent bump's reason names the parents' moves, and a broken update's reason names its apply record in the change, such as `deps/apply-r2.json`, and no log path: the logs are ignored, and the archive does not keep them. `report` writes each entry to the debt store itself, in the block `deps`: its title names the site, the advisories separated by ", " and, after " — ", the reason, its anchor is `package.json` for a package the root manifest declares and the lock file for another, its class is `debt`, its source is the change, and its `Due` cell holds the due date. It resolves the entry's ledger record as `tech-debt` at the new id, so the archive's `placements` step asks only about what the review left. A second `report` writes nothing twice. The Summary of `deps.md` lists the same debt entries that `report` prints, each with its id in the store. A later entry for the site that is due earlier supersedes the open one: the old ledger record is resolved as `accepted`, "superseded by" the new id, and its store entry is removed. An entry whose site a later step closed is dropped the same way. A `not_affected` site gets no debt entry, because its VEX statement lists all of its ids. It reads every apply record, so a ruled update that broke in one run and closed in a later one shows in both lists. It refuses a gate finding that has no ruling, a fix ruling that waits for its run, and a fix ruling that did not close its finding. After the review, the review record names `/adf:deps-audit <name>` as the next step, and the archive preflight and steps run as for a quick change. The command names `/adf:land` only when the archive report names it. An archive refusal stops the command: run it again only after you settle the refusal.

The commands that install or update refuse the main checkout: they run only in the change's worktree. When git cannot tell whether the root is the main checkout, they refuse too.

Run `/adf:deps-audit <name>` again to resume. `deps.mjs status` reads the records and names the step to resume at, so the session infers nothing from the files. The review context reads the lock file of npm, pnpm and yarn alike. Yarn Plug'n'Play keeps no `node_modules`, so there the repository URL is `none`.

## Settings

The key `deps` of `adf/settings.json` holds these values.

| Key | Meaning |
|---|---|
| `packageManager` | `npm`, `pnpm` or `yarn`. Empty: the command detects it. |
| `buildCommand` | The command that builds the project. |
| `runtimeScope` | `dependencies` or `bundle`. |
| `bundleStats` | With `bundle`: the command that writes the stats file, and its path. |
| `maxRounds` | The most rounds of the loop. The default is 5, so a transitive finding that appears in round 2 still reaches its override (refresh, parent, override). |
| `hold` | A package kept below a major version, with a reason. |
| `exclude` | A package left out, with a reason and an `until` date. |
| `accept` | An advisory id accepted, with a reason and an `until` date. |

After the `until` date, the finding is back in the gate, and `check` warns. See [Host files](../concepts/host-files.md).

## Pilot notes

- The residual agent and the reviewer run as the ADF plugin's agent types, such as `adf:architecture`. A runtime without the ADF plugin installed has no such agent type.
- The session passes `--root` to every script, the main checkout's included, because a runtime may run each command from another directory.

## What it does not do

- It does not scan the project's own code.
- It does not audit C, C++, firmware, container images or vendored code.
- It does not upload an SBOM to an outside service.
- It does not run on a schedule.
- It does not merge the merge request. After you merge it, run `/adf:land <name>`.
