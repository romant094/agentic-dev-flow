// One model of a change's plan.md, and the checks and computations a machine can do over it.
//
// The plan instruction asks an agent to keep plan.md anchored to tasks.md, to give every task
// the same fields, to reconcile every design risk, to sweep a deleted file's references and to
// build the Execution Graph from the tasks' file sets. Each of those is a rule a script states
// the same way every time; this module does them, and leaves to the agent what needs judgement:
// the content of a task, the partition into groups, raising a coupling floor, the criticality of
// a medium pair, and the reason text.
//
// Everything here is pure over text, except the functions that take an injected `grep` or `git`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { changeDir, globToRegExp, readChangeMeta } from './changes.mjs'
import { liveWave1, parseExecutionGraph as parseGraph, parseTaskList, singleGroup, stripComments } from './dispatch.mjs'
import { pathMatcher, plannedPaths } from './verify.mjs'
import { baseRef, EXTENSIONS, parseNameStatus, parsePlanTasks } from './plan-symbols.mjs'
import { readRegistry } from './registry.mjs'
import { gitIn } from './workspace.mjs'
import { CHANGES_DIR, COMMIT_SCOPE } from './layout.mjs'

export const LEVELS = ['mechanical', 'integration', 'architecture']
export const COUPLINGS = ['none', 'weak', 'medium', 'strong']
export const WEAK_OR_MEDIUM = 'weak-or-medium'
export const DEFAULT_CAP = 3

const rank = (coupling) => (coupling === WEAK_OR_MEDIUM ? 1 : COUPLINGS.indexOf(coupling))
const PATH_EXT = new RegExp(`\\.(?:${EXTENSIONS})$`)
export const isPathLike = (t) => /^[^\s()`]+$/.test(t) && (t.includes('/') || PATH_EXT.test(t))

// ---------------------------------------------------------------- tasks.md

const ITEM_LINE = /^[-*]\s+\[([ xX])\]\s+(\d+)\.(\d+)(?=\s|$)\s*(.*)$/

// The checkbox items of a tasks file, in order: { id, group, done, line, text }. `line` is 1-based.
export function parseTaskItems(text) {
  const items = []
  text.split('\n').forEach((raw, i) => {
    const m = ITEM_LINE.exec(raw)
    if (m) items.push({ id: `${m[2]}.${m[3]}`, group: Number(m[2]), done: m[1] !== ' ', line: i + 1, text: m[4] })
  })
  return items
}

// Backticked wording that has a path's shape but names no source file: an abbreviation such as
// `N/A`, a bare directory name such as `archived/`, a change artifact such as `verify.md`.
const ARTIFACTS = new Set(['brainstorm.md', 'proposal.md', 'design.md', 'tasks.md', 'plan.md', 'verify.md', 'review.md'])
const notAPath = (t) => /^[A-Z]{1,3}(?:\/[A-Z]{1,3})+$/.test(t) || /^[^/]+\/$/.test(t) || ARTIFACTS.has(t)

const COMMAND = /^(?:npm|npx|node|yarn|pnpm|git|cd|bash|sh|make|jest|vitest|pytest|go|cargo|docker|curl|python3?)\s/

// The grammar the apply phase parses, and the two kinds of "how" that belong in plan.md.
// Findings: { severity, kind, line, message }; an error makes the file unusable to apply.
export function lintTasks(text) {
  const findings = []
  const say = (severity, kind, line, message) => findings.push({ severity, kind, line, message })
  let group = null
  const seen = new Map()
  let inComment = false
  text.split('\n').forEach((raw, i) => {
    const line = i + 1
    // An HTML comment (the template's guidance) is not content.
    const wasComment = inComment
    if (raw.includes('<!--')) inComment = !raw.includes('-->', raw.lastIndexOf('<!--'))
    else if (inComment && raw.includes('-->')) inComment = false
    const visible = stripComments(raw)
    if (wasComment && !raw.includes('-->')) return
    if (!visible.trim()) return

    const heading = /^##\s+(.*)$/.exec(visible)
    if (heading) {
      const n = /^(\d+)\.\s+\S/.exec(heading[1])
      if (n) group = Number(n[1])
      else say('error', 'group-heading', line, `"## ${heading[1].trim()}" is not a numbered group heading such as "## 1. Name"`)
      return
    }
    if (/^\s*[-*]\s+\[/.test(visible)) {
      const m = ITEM_LINE.exec(visible)
      if (!m || !m[4].trim()) {
        say('error', 'checkbox-grammar', line, `"${visible.trim()}" is not "- [ ] X.Y description" at the start of the line`)
        return
      }
      const id = `${m[2]}.${m[3]}`
      if (group === null) say('error', 'no-group', line, `${id} stands under no numbered "##" group`)
      else if (Number(m[2]) !== group) say('error', 'group-mismatch', line, `${id} stands under group ${group}`)
      if (seen.has(id)) say('error', 'duplicate', line, `${id} is already item of line ${seen.get(id)}`)
      else seen.set(id, line)
    } else if (/^[-*]\s+\d+\.\d+\s/.test(visible)) {
      say('error', 'untracked-item', line, `"${visible.trim()}" has no checkbox, so apply does not track it`)
      return
    }
    for (const [, token] of visible.matchAll(/`([^`]+)`/g)) {
      if (COMMAND.test(token)) say('warning', 'command', line, `\`${token}\` looks like a command; test commands belong in plan.md`)
      else if (!notAPath(token) && isPathLike(token.replace(/:\d+(?:-\d+)?$/, ''))) say('warning', 'path', line, `\`${token}\` looks like a source path; paths belong in plan.md`)
    }
  })
  if (seen.size === 0) say('error', 'no-items', null, 'no "- [ ] X.Y" item found')
  return findings
}

// ---------------------------------------------------------------- plan.md

const LABELS = {
  files: /^\*\*Files:\*\*/,
  interfaces: /^\*\*Interfaces:\*\*/,
  level: /^\*\*Level:\*\*/,
  behaviour: /^\*\*Behaviou?r and acceptance:?\*\*/,
  defectClass: /^\*\*Defect class:\*\*/
}
const STEP = /^\s*-\s*\[[ xX]\]\s*\*\*Step\s+\d+\s*:\s*([^*]*)\*\*/

// Every task of a plan with the line numbers its findings point at. Files, consumes and
// produces come from plan-symbols' parser, so both scripts read the same plan the same way.
export function parsePlan(text) {
  const lines = text.split('\n')
  const parsed = parsePlanTasks(text)
  const starts = []
  lines.forEach((line, i) => {
    const m = /^###\s+Task\s+(\d+)\b\s*:?\s*(.*)$/.exec(line)
    if (m) starts.push({ number: Number(m[1]), i, title: m[2].trim() })
  })
  const tasks = starts.map(({ number, i, title }, k) => {
    const end = k + 1 < starts.length ? starts[k + 1].i : lines.length
    const at = (re) => {
      for (let j = i + 1; j < end; j++) if (re.test(lines[j])) return j
      return -1
    }
    const p = parsed[k]
    const fields = {}
    for (const [name, re] of Object.entries(LABELS)) {
      const j = at(re)
      if (j >= 0) fields[name] = j + 1
    }
    let level = null
    if (fields.level) {
      const value = lines[fields.level - 1].replace(LABELS.level, '').replace(/[`*]/g, '').trim()
      level = /^([A-Za-z-]+)/.exec(value)?.[1].toLowerCase() ?? ''
    }
    const steps = []
    for (let j = i + 1; j < end; j++) {
      const m = STEP.exec(lines[j])
      if (m) steps.push({ name: m[1].trim(), line: j + 1 })
    }
    const has = (word) => steps.find((s) => new RegExp(`\\b${word}\\b`, 'i').test(s.name))
    const implAt = at(/^>\s*Implements\s/)
    // A Files bullet's line: the first line of the block naming its path.
    const fileLine = (path) => {
      const from = fields.files ? fields.files : i + 1
      for (let j = from; j < end; j++) if (lines[j].includes(path)) return j + 1
      return fields.files ?? i + 1
    }
    const files = p.files.map((f) => ({ ...f, line: fileLine(f.bare ?? f.path.split('/').pop()) }))
    return {
      number,
      title,
      line: i + 1,
      end,
      implements: p.implements,
      implementsLine: implAt >= 0 ? implAt + 1 : null,
      fields,
      level,
      steps,
      red: Boolean(has('RED')),
      green: Boolean(has('GREEN')),
      refactor: has('REFACTOR')?.line ?? null,
      commit: Boolean(has('Commit')),
      // A verification-only task: its Commit step reads `— none…`, so its done reply may name no commit.
      commitsNothing: Boolean(has('Commit')) && /\*\*\s*[—–-]+\s*none\b/i.test(lines[has('Commit').line - 1]),
      files,
      consumes: p.consumes,
      produces: p.produces,
      text: lines.slice(i, end).join('\n')
    }
  })
  return { tasks, lines }
}

// The test-first tasks: those that carry both a RED and a GREEN step.
export const testFirst = (tasks) => tasks.filter((t) => t.red && t.green).map((t) => t.number)

// The acceptance items of a task: its **Behaviour and acceptance:** field, from the label line
// to the next label, heading, rule or step. A line that starts with a bullet or a number at
// column 0 opens an item; an indented line continues it; the text before the first item is a
// lead-in. A field with no such line is one item of prose, `listed` false.
const FIELD_END = /^(?:\*\*|#|---|\s*- \[[ xX]\])/
const ITEM_START = /^(?:[-*]|\d+\.)\s+\S/
export function acceptanceItems(task) {
  const lines = stripComments(String(task?.text ?? '')).split('\n')
  const start = lines.findIndex((l) => LABELS.behaviour.test(l))
  if (start < 0) return { items: [], listed: false }
  let end = start + 1
  while (end < lines.length && !FIELD_END.test(lines[end])) end++
  const lead = lines[start].replace(LABELS.behaviour, '')
  const field = lines.slice(start + 1, end).filter((l) => l.trim())
  const squash = (s) => s.replace(/\s+/g, ' ').trim()
  const items = []
  for (const line of field) {
    if (ITEM_START.test(line)) items.push(line.replace(/^(?:[-*]|\d+\.)\s+/, ''))
    else if (items.length) items[items.length - 1] += ` ${line}`
  }
  if (items.length) return { items: items.map(squash), listed: true }
  const whole = squash([lead, ...field].join(' '))
  return { items: whole ? [whole] : [], listed: false }
}

// The **Defect class:** field of a fix task: the label line's text is the class; each `- ` item
// is an instance when it is a backticked `path:line`, else it goes to `bad`. The field ends as
// the acceptance field does. Null without the label.
const INSTANCE = /^[-*]\s+`([^`]+?):(\d+)`/
export function defectClassOf(taskText) {
  const lines = stripComments(String(taskText ?? '')).split('\n')
  const start = lines.findIndex((l) => LABELS.defectClass.test(l))
  if (start < 0) return null
  let end = start + 1
  while (end < lines.length && !FIELD_END.test(lines[end])) end++
  const out = { text: lines[start].replace(LABELS.defectClass, '').trim(), instances: [], bad: [] }
  for (const line of lines.slice(start + 1, end).map((l) => l.trim())) {
    if (!/^[-*]\s/.test(line)) continue
    const m = INSTANCE.exec(line)
    if (m) out.instances.push({ path: m[1], line: Number(m[2]) })
    else out.bad.push(line)
  }
  return out
}

// ---------------------------------------------------------------- needs

const NEEDS_LINE = /^\*\*Needs:\*\*(.*)$/
export const NEED_WORD = /^[a-z][a-z0-9-]*$/

// The plan-level `**Needs:** <words>` lines, before the first task: what the change needs in its
// worktree besides its files, such as a database, as lowercase words separated by commas or
// spaces. The core knows no word; it passes them to the `provision` hook. `invalid` holds the
// tokens that are not a lowercase word, with their line.
export function parseNeeds(planText) {
  // A comment keeps its line breaks, so a line number stays the file's.
  const lines = String(planText ?? '').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, '')).split('\n')
  const first = lines.findIndex((l) => /^###\s+Task\s+\d+\b/.test(l))
  const needs = []
  const invalid = []
  let line = null
  lines.slice(0, first < 0 ? lines.length : first).forEach((raw, i) => {
    const m = NEEDS_LINE.exec(raw.trim())
    if (!m) return
    line ??= i + 1
    for (const token of m[1].replace(/`/g, '').split(/[\s,]+/).filter(Boolean)) {
      if (!NEED_WORD.test(token)) invalid.push({ token, line: i + 1 })
      else if (!needs.includes(token)) needs.push(token)
    }
  })
  return { needs, invalid, line }
}

// What a worktree of the change is provisioned with (lib/provision.mjs): the paths the plan's
// `**Files:**` blocks name, as verify reads them, and the plan's needs. Both empty without a plan.
export function planInputs(root, change) {
  let text
  try {
    text = readFileSync(join(changeDir(root, change), 'plan.md'), 'utf8')
  } catch {
    return { files: [], needs: [] }
  }
  return { files: plannedPaths(text).paths, needs: parseNeeds(text).needs }
}

// The package a path is in: the longest listed package it is under. With no list there is no
// package boundary, so a path is in none: top-level directories are not packages (they joined
// `apps/server` and `apps/client` and split `apps` from `tests`).
export function packageOf(path, packages) {
  return packages.map((p) => p.replace(/\/\*{1,2}$|\/+$/, '')).filter((p) => path === p || path.startsWith(`${p}/`)).sort((a, b) => b.length - a.length)[0] ?? null
}

// ---------------------------------------------------------------- risks

const STOP = new Set('the and for with from that this are was not but its may can into when which their have has one all any than then them they there will would been also only each per our out own'.split(' '))
const words = (s) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP.has(w))
      .map((w) => w.replace(/s$/, ''))
  )

// The risk bullets of design.md's Risks section: { id, text, line }. A risk written
// `[R1] <risk> → <mitigation>` carries the id R1; one in the older form `[<risk>] → <mitigation>`
// has the id null.
export function parseRisks(designText) {
  if (!designText) return []
  const lines = designText.split('\n')
  const start = lines.findIndex((l) => /^##\s+Risks\b/i.test(l))
  if (start < 0) return []
  const bullets = []
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) {
    if (/^[-*]\s/.test(lines[i])) bullets.push({ body: lines[i], line: i + 1 })
    else if (/^\s+\S/.test(lines[i]) && bullets.length) bullets.at(-1).body += ` ${lines[i].trim()}`
  }
  return bullets
    .map(({ body, line }) => {
      const withId = /^[-*]\s+\[(R\d+)\]\s*(.+?)\s*(?:→|->)/.exec(body)
      if (withId) return { id: withId[1], text: withId[2].trim(), line }
      const m = /^[-*]\s+\[([^\]]+)\]\s*(?:→|->)/.exec(body)
      return m ? { id: null, text: m[1].trim(), line } : null
    })
    .filter(Boolean)
}

const CITES = /\bTasks?\s+\d+|\bdefer/i

// The fallback for risks with no id: a plan line names a risk when it names a Task or a deferral
// and at least half the significant words of the shorter of the two are shared. Word overlap
// guesses, so lint reports what it leaves as a warning, never an error.
export function reconcileRisks(risks, planLines) {
  const candidates = planLines.filter((l) => CITES.test(l)).map(words)
  return risks.filter((risk) => {
    const want = words(risk.text)
    if (want.size === 0) return false
    return !candidates.some((have) => {
      const hits = [...want].filter((w) => have.has(w)).length
      return hits / Math.min(want.size, have.size) >= 0.5 && hits >= Math.min(2, want.size)
    })
  })
}

// Risks with an id are matched by the id alone: a plan line citing `R1` together with a Task or
// a deferral reconciles R1. Findings: { kind, id, line, planLine?, task?, message } where `line`
// is the design line and `planLine` the plan line (1-based).
export function reconcileRiskIds(risks, planLines, taskNumbers = []) {
  const findings = []
  const ids = new Map()
  for (const risk of risks.filter((r) => r.id)) {
    if (ids.has(risk.id)) findings.push({ kind: 'risk-duplicate-id', id: risk.id, line: risk.line, message: `the risk id ${risk.id} is used twice in design.md; give each risk its own` })
    else ids.set(risk.id, risk)
  }
  const cited = new Set()
  planLines.forEach((text, i) => {
    for (const m of text.matchAll(/\bR(\d+)\b/g)) {
      const id = `R${m[1]}`
      const bullet = new RegExp(`^\\s*[-*]\\s+[*\`[]*${id}\\b`).test(text)
      if (!ids.has(id)) {
        if (bullet && risks.some((r) => r.id)) findings.push({ kind: 'risk-unknown-id', id, line: null, planLine: i + 1, message: `the plan cites ${id}, which design.md does not define` })
        continue
      }
      if (!CITES.test(text)) continue
      cited.add(id)
      for (const t of text.matchAll(/\bTasks?\s+(\d+)/gi)) {
        const task = Number(t[1])
        if (!taskNumbers.includes(task)) findings.push({ kind: 'risk-unknown-task', id, line: ids.get(id).line, planLine: i + 1, task, message: `the plan reconciles ${id} with Task ${task}, which the plan does not have` })
      }
    }
  })
  for (const [id, risk] of ids)
    if (!cited.has(id)) findings.push({ kind: 'risk-unreconciled', id, line: risk.line, message: `no plan line cites ${id} ("${risk.text}") with a Task or \`deferred\`` })
  return findings
}

// ---------------------------------------------------------------- Delete sweep

// The names a source file exports, read from its text.
export function exportedNames(source) {
  const names = new Set()
  for (const m of source.matchAll(/^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1])
  for (const m of source.matchAll(/^\s*export\s*(?:type\s*)?\{([^}]*)\}/gm))
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (name && /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default') names.add(name)
    }
  return [...names].filter((n) => n.length >= 3)
}

// For each `Delete:` path, every file that still names it (its path, its file name, an import
// of its stem) or one of its exported names, outside the task's own Files block. `grep` is
// injected: grep({ fixed: [..], word }) → the tracked files matching any pattern, the change
// records excluded. `read(path)` returns the file's text or throws. `exclude(file)` names the
// files no finding is raised for: the knowledge base and the debt tree, which archive's ingest
// updates after the change lands.
export async function sweepDeletes(tasks, { grep, read, exclude = () => false }) {
  const findings = []
  for (const task of tasks) {
    const own = task.files.flatMap((f) => [f.path, ...(f.to ? [f.to] : [])]).map(pathMatcher)
    const ownsFile = (file) => own.some((covers) => covers(file))
    for (const f of task.files.filter((x) => x.verb === 'Delete')) {
      const base = f.path.split('/').pop()
      const stem = base.replace(/\.[^.]+$/, '')
      const patterns = [f.path, base, ...(stem !== base && stem !== 'index' ? [`/${stem}'`, `/${stem}"`] : [])]
      const report = (file, by, severity) =>
        findings.push({
          severity,
          kind: 'delete-reference',
          task: task.number,
          line: f.line,
          path: f.path,
          file,
          message: `Task ${task.number} deletes ${f.path}, and ${file} still names ${by}; list it in the task's Files`
        })
      const byPath = new Set()
      for (const file of await grep({ fixed: patterns, word: false })) {
        if (file === f.path || ownsFile(file) || exclude(file)) continue
        byPath.add(file)
        report(file, 'the file', 'error')
      }
      let source = ''
      try {
        source = await read(f.path)
      } catch {
        // already gone, or unreadable: only the path is searched
      }
      for (const name of exportedNames(source)) {
        for (const file of await grep({ fixed: [name], word: true })) {
          if (file === f.path || ownsFile(file) || byPath.has(file) || exclude(file)) continue
          report(file, `its export \`${name}\``, 'warning')
        }
      }
    }
  }
  return findings
}

// ---------------------------------------------------------------- plan lint

// Everything plan-lint checks except the graph and the Delete sweep. Inputs are texts; a missing
// design or guide is null. `provisioned` says whether the registry holds a `provision` provider:
// the core judges no need word, so a word is reported only when nothing would provide it.
// `frozen` names the groups an apply round froze (graphFindings).
// Findings: { severity, kind, task?, file, line, message }.
export function lintPlanText({ planText, tasksText, designText = null, packages = [], planFile = 'plan.md', tasksFile = 'tasks.md', designFile = 'design.md', provisioned = false, frozen = [] }) {
  const { tasks, lines } = parsePlan(planText)
  const findings = []
  const at = (file, line) => ({ file, line })
  const say = (severity, kind, where, message, extra = {}) => findings.push({ severity, kind, ...extra, ...where, message })
  const needs = parseNeeds(planText)
  for (const { token, line } of needs.invalid) say('warning', 'needs-word', at(planFile, line), `**Needs:** "${token}" is not a lowercase word; it is not passed on`)
  if (!provisioned)
    for (const word of needs.needs) say('warning', 'needs-unprovided', at(planFile, needs.line), `the plan needs "${word}", but no provision plugin is in the registry, so nothing provides it`, { need: word })
  if (!tasks.length) {
    say('error', 'no-tasks', at(planFile, null), 'no `### Task N` heading found')
    return { tasks, findings }
  }
  const items = parseTaskItems(tasksText ?? '')
  const ids = items.map((i) => i.id)
  const refs = new Map()

  tasks.forEach((t, k) => {
    const here = at(planFile, t.line)
    const x = { task: t.number }
    if (t.number !== k + 1) say('error', 'numbering', here, `Task ${t.number} is the plan's task ${k + 1}; number tasks 1, 2, 3 in order`, x)
    if (!t.implements) say('error', 'no-back-reference', here, `Task ${t.number} has no "> Implements tasks.md N.M" line`, x)
    else if (!ids.includes(t.implements))
      say('error', 'unknown-item', at(planFile, t.implementsLine), `Task ${t.number} implements ${t.implements}, which ${tasksFile} does not have; add the checkbox first`, x)
    else if (refs.has(t.implements))
      say('error', 'duplicate-reference', at(planFile, t.implementsLine), `Task ${t.number} implements ${t.implements}, as Task ${refs.get(t.implements)} does`, x)
    else if (ids[k] !== t.implements)
      say('error', 'order', at(planFile, t.implementsLine), `Task ${t.number} implements ${t.implements}; in ${tasksFile} order it is ${ids[k] ?? 'no item'}`, x)
    if (t.implements && !refs.has(t.implements)) refs.set(t.implements, t.number)

    for (const [name, label] of [['files', 'Files'], ['interfaces', 'Interfaces'], ['level', 'Level'], ['behaviour', 'Behaviour and acceptance']])
      if (!t.fields[name]) say('error', 'missing-field', here, `Task ${t.number} has no **${label}:**`, { ...x, field: label })
    if (t.fields.level && !LEVELS.includes(t.level))
      say('error', 'level', at(planFile, t.fields.level), `Task ${t.number} level "${t.level}" is not one of ${LEVELS.join(', ')}`, x)
    if (t.fields.behaviour && !acceptanceItems(t).listed && !items.some((i) => i.id === t.implements && i.done))
      say('warning', 'acceptance-list', at(planFile, t.fields.behaviour), `Task ${t.number}'s **Behaviour and acceptance:** is not a list; write one checkable behaviour per item, each line starting with "- "`, x)
    if (!t.commit) say('error', 'no-commit-step', here, `Task ${t.number} has no Commit step`, x)
    if (t.red !== t.green) say('error', 'red-green', here, `Task ${t.number} has ${t.red ? 'RED without GREEN' : 'GREEN without RED'}`, x)
    if (t.refactor) say('error', 'refactor-step', at(planFile, t.refactor), `Task ${t.number} has a REFACTOR step; no task gets one`, x)

    const spanned = [...new Set(t.files.flatMap((f) => [f.path, f.to].filter(Boolean)).map((p) => packageOf(p, packages)).filter(Boolean))]
    if (spanned.length >= 2)
      say('warning', 'cross-package', at(planFile, t.fields.files ?? t.line), `Task ${t.number} spans ${spanned.join(', ')}; split it if it also changes a failure or rollback path`, { ...x, packages: spanned })
  })
  for (const item of items)
    if (!refs.has(item.id)) say('error', 'unplanned-item', at(tasksFile, item.line), `${tasksFile} ${item.id} has no plan task`, { item: item.id })

  const risks = parseRisks(designText)
  for (const f of reconcileRiskIds(risks, lines, tasks.map((t) => t.number))) {
    const { kind, id, line, planLine, task, message } = f
    say('error', kind, planLine && kind !== 'risk-unknown-task' ? at(planFile, planLine) : at(designFile, line), message, { risk: id, ...(planLine ? { planLine } : {}), ...(task ? { task } : {}) })
  }
  for (const risk of reconcileRisks(risks.filter((r) => !r.id), lines))
    say('warning', 'risk-unreconciled', at(designFile, risk.line), `no plan line seems to name the risk "${risk.text}" with a Task or a deferral (matched by words, so unsure); write it as [R1] in design.md and cite R1 in the plan`, { risk: risk.text })

  for (const f of graphFindings(planText, tasks, { frozen })) findings.push({ ...f, file: planFile })
  return { tasks, findings }
}

// ---------------------------------------------------------------- Execution Graph

export { parseGraph, parseTaskList }

const pairKey = (a, b) => [a, b].sort().join('/')
const blocking = (p) => p.coupling === 'strong' || (p.coupling === 'medium' && /\bhigh\b/i.test(p.reason ?? ''))

// The file-overlap floor of two groups: `strong` when both write a file, `weak-or-medium` when
// they share a file one of them only reads (a Consumes path), `none` otherwise.
export function couplingFloor(a, b) {
  const both = [...a.writes].filter((f) => b.writes.has(f))
  if (both.length) return { floor: 'strong', shared: both }
  const shared = [...new Set([...a.writes, ...a.reads].filter((f) => b.writes.has(f) || b.reads.has(f)))]
  return shared.length ? { floor: WEAK_OR_MEDIUM, shared } : { floor: 'none', shared: [] }
}

function fileSets(tasks, numbers) {
  const writes = new Set()
  const reads = new Set()
  for (const t of tasks.filter((x) => numbers.includes(x.number))) {
    for (const f of t.files) {
      writes.add(f.path)
      if (f.to) writes.add(f.to)
    }
    for (const c of t.consumes) if (c.path) reads.add(c.path)
  }
  return { writes, reads }
}

// The waves and dependencies of a set of groups, from explicit dependencies and from the pairs
// that may not share a wave. Every group starts in wave 1; a group with a dependency, or the
// later of a blocking pair of wave-1 groups, goes to wave 2 and depends on the other. Returns
// errors for what would need a third tier.
export function assignWaves(letters, pairs, explicit = {}) {
  const wave = Object.fromEntries(letters.map((l) => [l, 1]))
  const dependsOn = Object.fromEntries(letters.map((l) => [l, [...(explicit[l] ?? [])]]))
  const errors = []
  for (const [g, deps] of Object.entries(explicit)) {
    if (!letters.includes(g)) errors.push(`dependency of unknown group ${g}`)
    else if (deps.length) wave[g] = 2
    for (const d of deps) if (!letters.includes(d)) errors.push(`group ${g} depends on unknown group ${d}`)
  }
  for (const a of letters)
    for (const b of letters.slice(letters.indexOf(a) + 1)) {
      const p = pairs.find((x) => pairKey(x.a, x.b) === pairKey(a, b))
      if (!p || !blocking(p)) continue
      if (wave[a] === 1 && wave[b] === 1) {
        wave[b] = 2
        dependsOn[b].push(a)
      } else if (wave[a] === 2 && wave[b] === 2) errors.push(`groups ${a} and ${b} are both wave 2 and may not share a wave; there is no wave 3`)
      else if (wave[a] === 2) dependsOn[a].push(b)
      else dependsOn[b].push(a)
    }
  for (const g of letters) {
    dependsOn[g] = [...new Set(dependsOn[g])]
    for (const d of dependsOn[g]) if (wave[d] === 2) errors.push(`group ${g} depends on wave-2 group ${d}; there is no wave 3`)
  }
  return { wave, dependsOn, errors }
}

// "A=1,2;B=3-5" → [{ letter, tasks }]
export function parseGroupsSpec(spec) {
  if (!spec || !spec.trim()) throw new Error('--groups is empty')
  return spec.split(';').map((part) => {
    const m = /^\s*(\w+)\s*=\s*(.+)$/.exec(part)
    if (!m) throw new Error(`"${part}" is not "<letter>=<task numbers>"`)
    const tasks = parseTaskList(m[2])
    if (!tasks.length) throw new Error(`group ${m[1]} has no task number`)
    return { letter: m[1], tasks }
  })
}

// "C=A,B;D=A" → { C: ['A', 'B'], D: ['A'] }
export function parseDependsSpec(spec) {
  if (!spec) return {}
  return Object.fromEntries(
    spec.split(';').map((part) => {
      const m = /^\s*(\w+)\s*=\s*([\w\s,]+)$/.exec(part)
      if (!m) throw new Error(`"${part}" is not "<group>=<group>,<group>"`)
      return [m[1], m[2].split(',').map((s) => s.trim()).filter(Boolean)]
    })
  )
}

// The graph of a chosen partition. `coupling` holds the agent's decisions per pair, keyed "A/B"
// or "A-B": { coupling, criticality?, reason? }. A decision may raise the floor, never lower it.
// Returns { groups, pairs, undecided, errors }; `undecided` lists the pairs whose floor is
// weak-or-medium and that no decision settles. `frozen` holds the groups an apply round froze,
// { <letter>: { wave, dependsOn } } as the current graph has them: they keep that wave and those
// dependencies, form no pair, and a dependency on one is met already, so assignWaves sees only
// the live groups.
export function computeGraph(tasks, spec, { depends = {}, coupling = {}, frozen = {} } = {}) {
  const errors = []
  const numbers = tasks.map((t) => t.number)
  const owner = new Map()
  for (const g of spec)
    for (const n of g.tasks) {
      if (!numbers.includes(n)) errors.push(`group ${g.letter} names Task ${n}, which the plan does not have`)
      else if (owner.has(n)) errors.push(`Task ${n} is in group ${owner.get(n)} and group ${g.letter}`)
      else owner.set(n, g.letter)
    }
  for (const n of numbers) if (!owner.has(n)) errors.push(`Task ${n} is in no group`)
  if (new Set(spec.map((g) => g.letter)).size !== spec.length) errors.push('a group letter is used twice')

  const decisions = Object.fromEntries(Object.entries(coupling).map(([k, v]) => [pairKey(...k.split(/[/-]/)), v]))
  const groups = spec.map((g) => ({ letter: g.letter, tasks: [...g.tasks].sort((a, b) => a - b), ...fileSets(tasks, g.tasks) }))
  const pairs = []
  const undecided = []
  const live = groups.filter((g) => !Object.hasOwn(frozen, g.letter))
  for (const a of live)
    for (const b of live.slice(live.indexOf(a) + 1)) {
      const { floor, shared } = couplingFloor(a, b)
      const d = decisions[pairKey(a.letter, b.letter)]
      const pair = { a: a.letter, b: b.letter, floor, shared, coupling: floor, reason: '' }
      if (d) {
        if (!COUPLINGS.includes(d.coupling)) errors.push(`pair ${a.letter}/${b.letter}: "${d.coupling}" is not one of ${COUPLINGS.join(', ')}`)
        else if (rank(d.coupling) < rank(floor)) errors.push(`pair ${a.letter}/${b.letter}: ${d.coupling} is below the floor ${floor}; a floor is only raised`)
        else if (d.coupling === 'medium' && !['high', 'low'].includes(d.criticality))
          errors.push(`pair ${a.letter}/${b.letter}: a medium pair needs criticality high or low`)
        pair.coupling = d.coupling
        pair.criticality = d.criticality
        pair.reason = d.reason ?? ''
      } else if (floor === WEAK_OR_MEDIUM) undecided.push(`${a.letter}/${b.letter}`)
      if (pair.coupling === 'medium' && pair.criticality) {
        const word = `${pair.criticality[0].toUpperCase()}${pair.criticality.slice(1)} criticality`
        if (!/\b(?:high|low)\b/i.test(pair.reason)) pair.reason = pair.reason ? `${word}: ${pair.reason}` : `${word}.`
      }
      if (!pair.reason && shared.length) pair.reason = `${floor === 'strong' ? 'Both write' : 'Share'} ${shared.map((f) => `\`${f}\``).join(', ')}.`
      pairs.push(pair)
    }
  const liveDepends = Object.fromEntries(
    Object.entries(depends)
      .filter(([g]) => !Object.hasOwn(frozen, g))
      .map(([g, deps]) => [g, deps.filter((d) => !Object.hasOwn(frozen, d))])
  )
  const { wave, dependsOn, errors: waveErrors } = assignWaves(
    live.map((g) => g.letter),
    pairs,
    liveDepends
  )
  errors.push(...waveErrors)
  for (const g of groups) {
    g.wave = frozen[g.letter]?.wave ?? wave[g.letter]
    g.dependsOn = frozen[g.letter]?.dependsOn ?? dependsOn[g.letter]
    g.files = [...new Set([...g.writes])].sort()
  }
  return { groups, pairs, undecided, errors }
}

const compress = (numbers) => {
  const out = []
  for (const n of numbers) {
    const last = out.at(-1)
    if (last && n === last[1] + 1) last[1] = n
    else out.push([n, n])
  }
  return out.map(([a, b]) => (a === b ? `${a}` : b === a + 1 ? `${a}, ${b}` : `${a}-${b}`)).join(', ')
}

// One row of the group table.
const groupRow = (g) => `| ${g.letter} | ${compress(g.tasks)} | ${g.files.length ? g.files.map((f) => `\`${f}\``).join(', ') : 'none'} | ${g.wave} |`

// The tables in the template's format, the one apply reads.
export function renderGraph({ groups, pairs }) {
  const out = ['| Group | Tasks | Files | Wave |', '|---|---|---|---|']
  for (const g of groups) out.push(groupRow(g))
  out.push('', '| Group A | Group B | Coupling | Reasoning (required if medium) |', '|---|---|---|---|')
  for (const p of pairs.filter((x) => x.coupling !== 'none')) out.push(`| ${p.a} | ${p.b} | ${p.coupling} | ${p.reason.replace(/\|/g, '\\|')} |`)
  const deps = groups.filter((g) => g.wave === 2)
  if (deps.length) out.push('')
  for (const g of deps) out.push(`Group ${g.letter} (wave 2) depends on: ${g.dependsOn.map((d) => `Group ${d}`).join(', ')}`)
  return out.join('\n')
}

// plan.md with its Execution Graph tables and dependency lines replaced by `rendered`. The
// section's prose stays, ahead of the tables; the template's guidance comments go. A plan with
// no section gets one before the first task (and before the rule that precedes it).
export function writeGraph(planText, rendered) {
  const lines = planText.split('\n')
  const graph = parseGraph(planText)
  if (!graph) {
    let at = lines.findIndex((l) => /^###\s+Task\s+\d/.test(l))
    if (at < 0) throw new Error('plan.md has no `### Task N` heading to put the graph before')
    let j = at - 1
    while (j >= 0 && !lines[j].trim()) j--
    if (j >= 0 && /^---\s*$/.test(lines[j])) at = j
    lines.splice(at, 0, '## Execution Graph', '', rendered, '')
    return lines.join('\n')
  }
  const body = stripComments(lines.slice(graph.line, graph.end).join('\n')).split('\n')
  const prose = body.filter((l) => !/^\s*\|/.test(l) && !/^Group\s+`?\w+`?\s*\(wave\s*2\)\s*depends\s+on:/i.test(l.trim()))
  // A closing rule stays after the tables.
  const trim = (xs) => {
    while (xs.length && !xs[0].trim()) xs.shift()
    while (xs.length && !xs.at(-1).trim()) xs.pop()
    return xs
  }
  trim(prose)
  const rule = prose.length && /^---\s*$/.test(prose.at(-1)) ? prose.pop() : null
  trim(prose)
  // Collapse the blank runs the removed tables leave behind.
  const kept = prose.filter((l, i) => l.trim() || prose[i - 1]?.trim())
  const section = ['', ...(kept.length ? [...kept, ''] : []), rendered, '', ...(rule ? [rule, ''] : [])]
  return [...lines.slice(0, graph.line), ...section, ...lines.slice(graph.end)].join('\n')
}

// The graph checks plan-lint runs and schedule refuses on: { severity, kind, line, message }.
// A pair with a group an apply round froze (`frozen`, letters) is no wave constraint and has no
// floor to keep, and a dependency on one is met already.
export function graphFindings(planText, tasks = parsePlan(planText).tasks, { frozen = [] } = {}) {
  const graph = parseGraph(planText)
  const findings = []
  const say = (severity, kind, line, message) => findings.push({ severity, kind, line, message })
  if (!graph) {
    say('error', 'graph-missing', null, 'plan.md has no `## Execution Graph` section; apply does not dispatch it')
    return findings
  }
  if (!graph.groups.length) {
    if (!graph.single) say('error', 'graph-no-groups', graph.line, 'the Execution Graph has no group table and does not state a single group')
    return findings
  }
  const letters = graph.groups.map((g) => g.letter)
  const seen = new Map()
  for (const g of graph.groups) {
    if (![1, 2].includes(g.wave)) say('error', 'graph-wave', g.line, `group ${g.letter} has wave "${g.wave}"; a wave is 1 or 2`)
    for (const n of g.tasks) {
      if (!tasks.some((t) => t.number === n)) say('error', 'graph-unknown-task', g.line, `group ${g.letter} names Task ${n}, which the plan does not have`)
      else if (seen.has(n)) say('error', 'graph-task-twice', g.line, `Task ${n} is in group ${seen.get(n)} and group ${g.letter}`)
      else seen.set(n, g.letter)
    }
  }
  for (const t of tasks) if (!seen.has(t.number)) say('error', 'graph-task-unassigned', graph.line, `Task ${t.number} is in no group`)
  const wave = Object.fromEntries(graph.groups.map((g) => [g.letter, g.wave]))
  for (const p of graph.pairs) {
    if (!letters.includes(p.a) || !letters.includes(p.b)) {
      say('error', 'graph-unknown-group', p.line, `pair ${p.a}/${p.b} names a group the table does not have`)
      continue
    }
    if (!COUPLINGS.includes(p.coupling)) say('error', 'graph-coupling', p.line, `pair ${p.a}/${p.b}: "${p.coupling}" is not one of ${COUPLINGS.join(', ')}`)
    if (p.coupling === 'medium' && !/\b(?:high|low)\b/i.test(p.reason)) say('error', 'graph-criticality', p.line, `pair ${p.a}/${p.b} is medium and does not say high or low criticality`)
    if (blocking(p) && wave[p.a] === wave[p.b] && !frozen.includes(p.a) && !frozen.includes(p.b)) say('error', 'graph-same-wave', p.line, `pair ${p.a}/${p.b} is ${p.coupling}${p.coupling === 'medium' ? ' high-criticality' : ''} and both are wave ${wave[p.a]}`)
  }
  // The floor from the tasks' own files: a declared coupling below it is a lowered floor.
  const sets = Object.fromEntries(graph.groups.map((g) => [g.letter, fileSets(tasks, g.tasks)]))
  const live = letters.filter((l) => !frozen.includes(l))
  for (const a of live)
    for (const b of live.slice(live.indexOf(a) + 1)) {
      const { floor, shared } = couplingFloor(sets[a], sets[b])
      if (floor === 'none') continue
      const p = graph.pairs.find((x) => pairKey(x.a, x.b) === pairKey(a, b))
      const declared = p && COUPLINGS.includes(p.coupling) ? p.coupling : 'none'
      if (rank(declared) < rank(floor))
        say('error', 'graph-floor', p?.line ?? graph.line, `pair ${a}/${b} is ${declared}, below its floor ${floor} (${shared.join(', ')}); a floor is only raised`)
    }
  for (const [g, deps] of Object.entries(graph.depends)) {
    if (!letters.includes(g)) say('error', 'graph-unknown-group', graph.line, `a dependency names group ${g}, which the table does not have`)
    else if (wave[g] !== 2) say('error', 'graph-dependency-wave', graph.line, `group ${g} has a dependency but is wave ${wave[g]}`)
    for (const d of deps) {
      if (!letters.includes(d)) say('error', 'graph-unknown-group', graph.line, `group ${g} depends on group ${d}, which the table does not have`)
      else if (wave[d] === 2 && !frozen.includes(d)) say('error', 'graph-depends-on-wave-2', graph.line, `group ${g} depends on wave-2 group ${d}; there is no wave 3`)
    }
  }
  for (const g of graph.groups.filter((x) => x.wave === 2)) {
    const coupled = graph.pairs.some((p) => blocking(p) && (p.a === g.letter || p.b === g.letter))
    if (!graph.depends[g.letter]?.length && !coupled)
      say('warning', 'graph-wave-2-unexplained', g.line, `group ${g.letter} is wave 2 with no stated dependency and no blocking pair; schedule makes it wait for every wave-1 group`)
  }
  return findings
}

// ---------------------------------------------------------------- schedule

// Which groups run now. `state(n, letter)` → { merged, kept } is injected (git). `ticked(item)`
// says whether a tasks.md item is ticked. Groups are numbered by their row, the first row 1.
// The groups an apply round froze (`frozen`, letters) are merged, or done in the single-group
// case, and do not count toward it (lib/dispatch.mjs singleGroup, the rule planDispatch places a
// task by): a round whose one live wave-1 group is its own runs in the change worktree.
export function schedule(planText, { state, ticked = () => false, cap = DEFAULT_CAP, frozen = [] }) {
  const graph = parseGraph(planText)
  const { tasks } = parsePlan(planText)
  const errors = graphFindings(planText, tasks, { frozen }).filter((f) => f.severity === 'error')
  if (errors.length) return { ok: false, findings: errors }
  const rows = graph.groups.length ? graph.groups : [{ letter: 'A', tasks: tasks.map((t) => t.number), wave: 1 }]
  const wave1 = liveWave1(rows, frozen)
  const items = Object.fromEntries(tasks.map((t) => [t.number, t.implements]))
  const groups = rows.map((g, i) => {
    const explicit = graph.depends[g.letter] ?? []
    const coupled = graph.pairs
      .filter((p) => blocking(p) && (p.a === g.letter || p.b === g.letter))
      .map((p) => (p.a === g.letter ? p.b : p.a))
      .filter((other) => rows.find((r) => r.letter === other)?.wave === 1)
    let dependsOn = g.wave === 2 ? [...new Set([...explicit, ...coupled])] : []
    if (g.wave === 2 && !dependsOn.length) dependsOn = wave1
    const n = i + 1
    const done = g.tasks.every((t) => items[t] && ticked(items[t]))
    return { n, letter: g.letter, tasks: g.tasks, wave: g.wave, dependsOn, done, ...state(n, g.letter) }
  })
  const single = singleGroup(rows, frozen)
  const byLetter = Object.fromEntries(groups.map((g) => [g.letter, g]))
  for (const g of groups) {
    if (frozen.includes(g.letter)) g.state = single ? 'done' : 'merged'
    else if (single) g.state = g.done ? 'done' : 'pending'
    else g.state = g.merged ? 'merged' : g.kept ? 'running' : 'pending'
  }
  const pending = groups.filter((g) => g.state === 'pending')
  if (single) return { ok: true, single, cap, groups, startNow: pending.slice(0, 1).map((g) => g.n), waiting: pending.slice(1).map((g) => g.n) }
  const ready = pending.filter((g) => g.dependsOn.every((d) => byLetter[d]?.state === 'merged'))
  const slots = Math.max(0, cap - groups.filter((g) => g.state === 'running').length)
  const startNow = ready.slice(0, slots).map((g) => g.n)
  return { ok: true, single, cap, groups, startNow, waiting: pending.filter((g) => !startNow.includes(g.n)).map((g) => g.n) }
}

// ---------------------------------------------------------------- added during apply

// The tasks whose **Files:** bound a dispatch, from the parts of its name: its task, its group's
// tasks in the Execution Graph ([] for an unknown group), or every task of the plan.
export function dispatchTasks(planText, parts) {
  if (parts.task !== undefined) return [parts.task]
  if (parts.group !== undefined) return parseGraph(planText)?.groups.find((g) => g.letter === parts.group)?.tasks ?? []
  return parsePlan(planText).tasks.map((t) => t.number)
}

// The paths each task's Files block names, as verify reads them.
export function taskMatchers(tasks) {
  return tasks.map((t) => ({ number: t.number, covers: plannedPaths(t.text).paths.map(pathMatcher) }))
}

// The files `commits` touched that no task names, each with the task that owns it: the one
// whose files the commits touching it changed most (ties to the lower number), or null.
// commits: [{ sha, files }]; exempt(file) excludes the change records and outsidePlan.
export function unplannedFiles(planText, commits, { exempt = () => false, status = {} } = {}) {
  const { tasks } = parsePlan(planText)
  const per = taskMatchers(tasks)
  const all = plannedPaths(planText).paths.map(pathMatcher)
  const out = new Map()
  for (const { sha, files } of commits)
    for (const file of files) {
      if (exempt(file) || all.some((covers) => covers(file))) continue
      if (!out.has(file)) out.set(file, { file, commits: [], votes: new Map() })
      const entry = out.get(file)
      entry.commits.push(sha)
      for (const other of files)
        for (const t of per) if (t.covers.some((covers) => covers(other))) entry.votes.set(t.number, (entry.votes.get(t.number) ?? 0) + 1)
    }
  return [...out.values()].map(({ file, commits: shas, votes }) => {
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])
    return { file, verb: status[file] ?? 'Modify', commits: shas, owner: ranked[0]?.[0] ?? null, votes: Object.fromEntries(ranked) }
  })
}

// The commits of a range with the files each touched, and the verb of each file over the whole
// range: Create for an added file, Delete for a removed one. The range is `<from>..<to>`; without
// it, the change's base (its metadata, `origin/<base>` when that ref exists) to HEAD.
export function rangeCommits(root, change, { range, git = gitIn(root) } = {}) {
  let from
  let to
  let base
  if (range !== undefined) {
    const m = /^([^.\s]+)\.\.([^.\s]+)$/.exec(range)
    if (!m) throw new Error(`range "${range}" is not <from>..<to>`)
    ;[, from, to] = m
    base = from
  } else {
    // No metadata: baseRef names the missing base.
    base = baseRef(readChangeMeta(root, changeDir(root, change)), (name) => {
      try {
        git('rev-parse', '--verify', '--quiet', name)
        return true
      } catch {
        return false
      }
    })
    from = git('merge-base', base, 'HEAD')
    to = 'HEAD'
  }
  const commits = git('log', '--no-renames', '--name-only', '--format=%x1e%H', `${from}..${to}`)
    .split('\x1e')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      const [sha, ...files] = c.split('\n').map((l) => l.trim())
      return { sha, files: files.filter(Boolean) }
    })
  const changes = parseNameStatus(git('diff', '--no-renames', '--name-status', `${from}..${to}`))
  const status = {}
  for (const f of changes.added) status[f] = 'Create'
  for (const f of changes.removed) status[f] = 'Delete'
  return { base, commits, status }
}

// The files a range touched that no task of the plan names, the change records and the
// registry's outsidePlan globs exempt: { base, files: [{ file, verb, commits, owner, votes }] }.
// `owner` forces the owning task (a task's own fix round); otherwise the task whose files the
// same commits touched most.
export function unplannedIn(root, change, planText, { range, owner, git = gitIn(root) } = {}) {
  const { base, commits, status } = rangeCommits(root, change, { range, git })
  const prefix = `${CHANGES_DIR}/${change}/`
  const allowed = (readRegistry(root)?.outsidePlan ?? []).map((g) => globToRegExp(g))
  const exempt = (file) => file.startsWith(prefix) || allowed.some((re) => re.test(file))
  const files = unplannedFiles(planText, commits, { exempt, status })
  return { base, files: owner === undefined ? files : files.map((f) => ({ ...f, owner })) }
}

// The message of the commit `plan.mjs added --commit` makes.
export const addedMessage = (change) => `docs(${COMMIT_SCOPE}): record work added during apply to ${change}`

// plan.md with ``- <Verb>: `<path>` — Added during apply, <date>: <why>`` appended to Task N's
// Files block. A path the task already names is left alone.
export function addDuringApply(planText, { task, path, why, verb = 'Modify', date }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new Error(`date "${date}" is not YYYY-MM-DD`)
  if (!why || !why.trim()) throw new Error('--why is empty')
  if (!['Create', 'Modify', 'Test', 'Move', 'Delete', 'Revert'].includes(verb)) throw new Error(`verb "${verb}" is not a Files verb`)
  const { tasks, lines } = parsePlan(planText)
  const t = tasks.find((x) => x.number === task)
  if (!t) throw new Error(`plan.md has no Task ${task}`)
  if (!t.fields.files) throw new Error(`Task ${task} has no **Files:** block`)
  if (plannedPaths(t.text).paths.map(pathMatcher).some((covers) => covers(path))) return { text: planText, added: false, task, line: null, bullet: null }
  // The block runs from its label to the next label, step, heading or rule; blank lines inside
  // it do not end it.
  let last = t.fields.files - 1
  for (let j = t.fields.files; j < t.end; j++) {
    const line = lines[j]
    if (/^(?:\*\*|#|---|\s*- \[[ xX]\])/.test(line)) break
    if (line.trim() && !/^\s*<!--.*-->\s*$/.test(line)) last = j
  }
  const bullet = `- ${verb}: \`${path}\` — Added during apply, ${date}: ${why.trim()}`
  lines.splice(last + 1, 0, bullet)
  return { text: lines.join('\n'), added: true, task, line: last + 2, bullet }
}

// ---------------------------------------------------------------- an apply round

// The groups an apply round freezes as its base (`plan.mjs reopen`): every task ticked, and
// merged, or done in the single-group case; those an earlier round froze stay frozen. None when
// the graph has no group table or is defective.
export function frozenGroups(planText, { state, ticked, frozen = [] }) {
  if (!parseGraph(planText)?.groups.length) return []
  const s = schedule(planText, { state, ticked, frozen })
  if (!s.ok) return []
  return s.groups.filter((g) => g.done && (s.single || g.state === 'merged')).map((g) => g.letter)
}

// The tasks a final review reads, ascending: every plan task in round 0 (`round` null), else the
// plan tasks whose `> Implements` item is one of the apply round's tasks.md items
// (lib/ledger.mjs applyRound).
export function roundTasks(planText, round) {
  const tasks = parsePlanTasks(planText)
  const picked = round ? tasks.filter((t) => round.tasks.includes(t.implements)) : tasks
  return picked.map((t) => t.number).sort((a, b) => a - b)
}

// tasks.md and plan.md with one fix task of apply round `round` appended. The item goes under the
// round's own tasks.md group (`## <n>. Apply round <round>`, new on the round's first task; `item`
// names its number after that), the task after the plan's last with its back-reference, and, when
// the Execution Graph has a group table, into the round's own row (`group`; a new wave-1 row with
// the next free letter on the round's first task). `body` is the agent's text below the
// back-reference: Files, Interfaces, Level, Behaviour and acceptance, the steps.
// Returns { planText, tasksText, task, item, group }; `group` null without a group table.
export function addRoundTask({ planText, tasksText, title, body, round, item = null, group = null }) {
  if (typeof title !== 'string' || !title.trim() || title.includes('\n')) throw new Error('--title must be one non-empty line')
  if (!String(body ?? '').trim()) throw new Error('the task file is empty')
  if (/^###\s|^>\s*Implements\s/m.test(body)) throw new Error('the task file holds a "###" heading or an "> Implements" line; give only the text below them, the script writes both')
  const defect = defectClassOf(body)
  if (!defect) throw new Error('the task file has no **Defect class:** field: one sentence of the class, then one item per instance, each a backticked `path:line`')
  if (!defect.text) throw new Error('**Defect class:** states no class: write the rule the defect breaks after the label')
  if (!defect.instances.length && !defect.bad.length) throw new Error('**Defect class:** lists no instance: add one item per instance, each a backticked `path:line`')
  if (defect.bad.length) throw new Error(`**Defect class:** item "${defect.bad[0]}" is not a backticked \`path:line\``)
  const covers = plannedPaths(`### Task 1: x\n${body}`).paths.map(pathMatcher)
  const outside = defect.instances.find((i) => !covers.some((c) => c(i.path)))
  if (outside) throw new Error(`the instance \`${outside.path}:${outside.line}\` is outside the task's **Files:**; add its file there`)
  const items = parseTaskItems(tasksText)
  const n = item ?? Math.max(0, ...items.map((i) => i.group)) + 1
  const own = items.filter((i) => i.group === n)
  if (item !== null && own.length === 0) throw new Error(`tasks.md has no item of group ${n}, the round's`)
  const id = `${n}.${own.length + 1}`
  const tasksLines = tasksText.replace(/\n+$/, '').split('\n')
  if (own.length) tasksLines.splice(own.at(-1).line, 0, `- [ ] ${id} ${title.trim()}`)
  else tasksLines.push('', `## ${n}. Apply round ${round}`, '', `- [ ] ${id} ${title.trim()}`)
  const number = parsePlan(planText).tasks.length + 1
  let text = `${planText.replace(/\n+$/, '')}\n\n### Task ${number}: ${title.trim()}\n\n> Implements \`tasks.md\` ${id}.\n\n${body.trim()}\n`
  const graph = parseGraph(text)
  let letter = null
  if (graph?.groups.length) {
    const added = parsePlan(text).tasks.at(-1).files.flatMap((f) => [f.path, f.to].filter(Boolean))
    const lines = text.split('\n')
    const row = group === null ? null : graph.groups.find((g) => g.letter === group)
    if (group !== null && !row) throw new Error(`the Execution Graph has no group ${group}, the round's`)
    if (row) {
      letter = row.letter
      lines[row.line - 1] = groupRow({ letter, tasks: [...row.tasks, number], files: [...new Set([...row.files, ...added])].sort(), wave: row.wave })
    } else {
      const code = Math.max(...graph.groups.map((g) => g.letter.charCodeAt(0))) + 1
      if (code > 'Z'.charCodeAt(0)) throw new Error('the Execution Graph has no free group letter left')
      letter = String.fromCharCode(code)
      lines.splice(graph.groups.at(-1).line, 0, groupRow({ letter, tasks: [number], files: [...new Set(added)].sort(), wave: 1 }))
    }
    text = lines.join('\n')
  }
  return { planText: text, tasksText: `${tasksLines.join('\n')}\n`, task: number, item: id, group: letter }
}
