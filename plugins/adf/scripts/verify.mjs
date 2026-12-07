#!/usr/bin/env node
// CLI over lib/verify.mjs. Prints one JSON object on stdout; exit 1 on a refusal, a failing
// check (run, skill-edit) or a FAIL verdict (verdict), exit 2 on a usage error. --root is the
// change worktree (default: the current directory).
//
//   verify.mjs run --change <name> [--root <dir>] [--fresh] [--suite] [--skill-edit <sha> ...]
//       run the mechanical checks; each writes its raw output under
//       .superpowers/sdd/<change>/verify/ and the list is kept in verify/run.json with the
//       session id. A run in another session than the one that wrote run.json (read from
//       CLAUDE_CODE_SESSION_ID), or at a HEAD other than run.json's moved by a commit the review
//       reads (not one only under the change's directory or of filtered files), clears that
//       directory first and starts a new verify session; --fresh forces the clearing.
//       The approved skill edits are the ledger's skill-edit records; --skill-edit names more.
//       --suite: when the test-record check fails (no record, or a stale one), the whole suite
//       runs in the same call with the base check and writes verify/test-record.json
//       (lib/suite.mjs runSuite), returned as `suite`; when the record is current, a
//       test-record section an earlier re-run left is removed, so the record is cited. `ok`
//       reads the section's verdict in place of the check's
//   verify.mjs verdict --change <name> [--root <dir>] [--out <file>] [--report]
//       read run.json and the verify/<id>.json sections, apply the developer's rulings from the
//       ledger, and compute the `Verdict:` line. A refusal lists `refusals`, `redispatch` (the
//       section ids to dispatch again), `needsRuling` (the not-run checks) and `rerun`, and the
//       exact command for each: `redispatchCommands` (the dispatch.mjs prompt call of c4 and c8,
//       the suite run, the developer call), `rulingCommands` (the ledger ruling, the reason left
//       to the developer) and `rerunCommand`; while a doc edit of verify c4 waits, also
//       `docEditCommand` (verify.mjs doc-edit) and `declineCommand` (the ledger ruling on doc-edit
//       that records the developer's decline). --out
//       also writes the result to a file; --report adds `report`, the text block to show
//   verify.mjs assemble --change <name> [--root <dir>] [--commit]
//       render adf/changes/<change>/verify.md from the template, run.json, the sections,
//       the verdict, the rulings, the approved skill edits and the doc edits; its last line is the verdict's
//       `line`. --commit commits the record alone ("docs(adf): verify <change>").
//       Refused when the verdict refuses: { ok:false, refusals, redispatch, needsRuling, report }.
//       Otherwise { ok:true, file, verdict, line, commit, report }, also on a FAIL verdict
//   verify.mjs skill-edit --change <name> --message "<type(scope): description>"
//                         [--diff-file <file>] [--root <dir>]
//       --diff-file: apply the approved diff with `git apply` (from the file's first
//       `diff --git` line), refused when a path of it lies outside .claude/skills/, when the tree
//       already holds a change, or when it does not apply cleanly. Without it, a clean tree takes
//       verify/c8.diff, the CONFIRMED patches of the accepted c8 reply, when it exists, and a tree
//       holding the edit already is committed as it is. Then commit the skill edit, refused when any staged, changed or
//       untracked path lies outside .claude/skills/; record its sha in the ledger; run again, and on a
//       stale test record the suite, as run --suite does
//   verify.mjs doc-edit --change <name> --message "<type(scope): description>" [--root <dir>]
//       apply verify/c4.diff, the doc-drift patches of the accepted verify c4 reply, all or none,
//       with `git apply`; commit their files alone; write the ledger's doc-edit record (the sha, the
//       c4 reply, the files). Refused, writing nothing, when the c4 section lists no doc edit or
//       is not the section of the last accepted verify c4 reply, when a doc-edit record already
//       names that reply, when c4.diff is missing or is not that reply's patches joined, when the
//       guard refuses a path (a dot path, adf/ but the change's design.md, a file not tracked by
//       that exact name, more than a text edit), when the tree already holds a change, and when
//       the diff no longer applies; a failed commit reverses the patch, and the error names the
//       state. Then run again, and on a stale test record the suite, as run --suite does. The
//       commit keeps the verify session, and out-of-plan exempts its files. No approval is asked
//   verify.mjs skill-candidates --change <name> [--root <dir>]
//       the lines of each host .claude/skills/*/SKILL.md and README.md that name a path,
//       symbol, command or route the range's diff changed; the listing also goes to
//       verify/c8-candidates.txt, the input of the verify c8 dispatch, and to
//       verify/c8-candidates.json, the list its reply is checked against
//   verify.mjs prompts --change <name> [--root <dir>]
//       skill-candidates, then the prompt of the verify c4 and the verify c8 dispatch, each as
//       dispatch.mjs prompt writes it: { ok, candidates, dispatches: [{ check, name, agent (in
//       Codex level and reasoningEffort, and `model` when the settings map the level), replyFile,
//       prompt }] }; each reply is recorded with dispatch.mjs reply, which writes the section
//   verify.mjs developer --change <name> --text-file <file> --verdict <pass|warn|fail|not-run>
//                        [--summary <text>] [--root <dir>]
//       write verify/developer.txt (the file's text, verbatim) and its section developer.json;
//       remove the c4 section, which judged what was exercised without it, and list it as `stale`
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run as dispatchCli } from './dispatch.mjs'
import { isMain } from './lib/main.mjs'
import { detectRuntime } from './lib/runtime.mjs'
import { schemaOf } from './lib/schema.mjs'
import { runSuite, SECTION_ID } from './lib/suite.mjs'
import { assemble, computeVerdict, docEdit, REQUIRED_SECTIONS, renderReport, runChecks, skillCandidates, skillEdit, verifyDir, writeDeveloper } from './lib/verify.mjs'

export const USAGE = `usage:
  verify.mjs run --change <name> [--root <dir>] [--fresh] [--suite] [--skill-edit <sha> ...]
  verify.mjs verdict --change <name> [--root <dir>] [--out <file>] [--report]
  verify.mjs assemble --change <name> [--root <dir>] [--commit]
  verify.mjs skill-edit --change <name> --message <message> [--diff-file <file>] [--root <dir>]
  verify.mjs doc-edit --change <name> --message <message> [--root <dir>]
  verify.mjs skill-candidates --change <name> [--root <dir>]
  verify.mjs prompts --change <name> [--root <dir>]
  verify.mjs developer --change <name> --text-file <file> --verdict <verdict> [--summary <text>] [--root <dir>]`

export class UsageError extends Error {}

const VALUED = ['--change', '--root', '--skill-edit', '--out', '--message', '--diff-file', '--text-file', '--verdict', '--summary']
const BOOLEAN = ['--fresh', '--suite', '--report', '--commit']
// The options each subcommand takes, besides --change and --root.
const TAKES = {
  run: ['fresh', 'suite', 'skill-edit'],
  verdict: ['out', 'report'],
  assemble: ['commit'],
  'skill-edit': ['message', 'diff-file'],
  'doc-edit': ['message'],
  'skill-candidates': [],
  prompts: [],
  developer: ['text-file', 'verdict', 'summary']
}

function parse(argv) {
  const values = { 'skill-edit': [] }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (BOOLEAN.includes(arg)) {
      values[arg.slice(2)] = true
      continue
    }
    if (!VALUED.includes(arg)) {
      rest.push(arg)
      continue
    }
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a value`)
    if (arg === '--skill-edit') values['skill-edit'].push(value)
    else if (values[arg.slice(2)] !== undefined) throw new UsageError(`${arg} is given twice`)
    else values[arg.slice(2)] = value
    i++
  }
  if (values['skill-edit'].length === 0) delete values['skill-edit']
  return { values, rest }
}

// run --suite: a failing test-record check (no record, or a stale one) is answered in the same
// call by the whole suite with the base check, which writes the test-record section; a current
// record removes a section an earlier re-run left, so the record is cited.
function withSuite(root, change, result) {
  const check = result.checks.find((c) => c.id === SECTION_ID)
  const dir = verifyDir(resolve(root), change)
  if (check.verdict !== 'fail') {
    for (const f of [`${SECTION_ID}.json`, `${SECTION_ID}-suite.txt`]) if (existsSync(join(dir, f))) rmSync(join(dir, f))
    return { ...result, suite: null }
  }
  const suite = runSuite(root, { change, baseCheck: true, section: SECTION_ID })
  const verdicts = result.checks.map((c) => (c.id === SECTION_ID ? suite.section.verdict : c.verdict))
  return { ...result, suite, ok: !verdicts.includes('fail') }
}

// An edit that commits changes HEAD, so the test record may turn stale: the run after it takes
// the suite as run --suite does (skill-edit, doc-edit). The edit's own ok stays true; the run's result is under `run`.
function afterEdit(root, change, edit) {
  return { ...edit, run: withSuite(root, change, edit.run) }
}

export function run(argv, { cwd = process.cwd(), env = process.env, runtime = detectRuntime({ env, scriptPath: fileURLToPath(import.meta.url) }) } = {}) {
  const { values, rest } = parse(argv)
  const [command, ...extra] = rest
  const { change, root = cwd } = values
  if (!change || extra.length > 0 || !Object.hasOwn(TAKES, command)) throw new UsageError(USAGE)
  const stray = Object.keys(values).filter((k) => k !== 'change' && k !== 'root' && !TAKES[command].includes(k))
  if (stray.length > 0) throw new UsageError(`--${stray.join(', --')} does not belong to ${command}`)
  const tracks = () => schemaOf(root, change).apply?.tracks ?? 'tasks.md'
  switch (command) {
    case 'run': {
      const result = runChecks(root, { change, skillEdits: values['skill-edit'] ?? [], fresh: Boolean(values.fresh), tracks: tracks(), env })
      return values.suite ? withSuite(root, change, result) : result
    }
    case 'verdict': {
      const result = computeVerdict(root, { change })
      const out = values.report ? { ...result, report: renderReport(result, { change }) } : result
      if (values.out) writeFileSync(resolve(cwd, values.out), `${JSON.stringify(out, null, 2)}\n`, 'utf8')
      return out
    }
    case 'assemble':
      return assemble(root, { change, commit: Boolean(values.commit) })
    case 'skill-edit':
      if (!values.message) throw new UsageError('skill-edit needs --message')
      return afterEdit(root, change, skillEdit(root, {
        change,
        message: values.message,
        diff: values['diff-file'] === undefined ? null : readFileSync(resolve(cwd, values['diff-file']), 'utf8'),
        tracks: tracks(),
        env
      }))
    case 'doc-edit':
      if (!values.message) throw new UsageError('doc-edit needs --message')
      return afterEdit(root, change, docEdit(root, { change, message: values.message, tracks: tracks(), env }))
    case 'skill-candidates':
      return skillCandidates(root, { change })
    case 'prompts': {
      const candidates = skillCandidates(root, { change })
      const dispatches = REQUIRED_SECTIONS.map((check) => {
        // The runtime's agent fields (`agent`, or `level` and `reasoningEffort`, and `model` when
        // the settings map the level) pass through.
        const { name, agent, level, reasoningEffort, model, replyFile, prompt } = dispatchCli(['prompt', '--change', change, '--role', 'verify', '--check', check, '--root', resolve(cwd, root)], { cwd, env, runtime })
        return { check, name, ...(agent === undefined ? { level, reasoningEffort } : { agent }), ...(model === undefined ? {} : { model }), replyFile, prompt }
      })
      return { ok: true, candidates, dispatches }
    }
    case 'developer':
      if (!values['text-file'] || !values.verdict) throw new UsageError('developer needs --text-file and --verdict')
      return writeDeveloper(root, { change, text: readFileSync(resolve(cwd, values['text-file']), 'utf8'), verdict: values.verdict, summary: values.summary })
  }
}

if (isMain(import.meta.url)) {
  try {
    const result = run(process.argv.slice(2))
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = result.ok === false ? 1 : 0
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message, ...(error instanceof UsageError ? { usage: USAGE } : {}) })}\n`)
    process.exitCode = error instanceof UsageError ? 2 : 1
  }
}
