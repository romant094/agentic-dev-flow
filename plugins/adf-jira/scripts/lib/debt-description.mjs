// The description of the issue that mirrors a group of debt entries: rendered by script from a
// template, never written by an agent. The default template ships in the plugin
// (templates/debt.md); the registry config's `debtTemplate` names a host file that replaces it.
//
// Template format: the one section `<!-- description -->`, in the format of the hand-off
// template (lib/comment.mjs); text above the marker is a preface and is not rendered. Inside it
// one block, `{{#entries}}` to `{{/entries}}` on lines of their own, repeats once per entry
// with {{id}}, {{title}}, {{anchors}}, {{class}} and {{block}}; {{root}}, the debt tree's
// directory, may stand anywhere.
//
// The rendered description is a block sync-debt owns inside the issue's description: its first
// head line and its last tail line mark it (blockMarkers), so a rerun replaces only the block and
// a person's text above or below it stays. A template must have a non-blank head and tail. A
// description of the previous, one-entry template (PREVIOUS_SHAPE) is sync-debt's own whole: the
// first sync renders it again as the group's block. debtShape is the shape of a whole rendered
// description: a regular expression over its non-blank lines (lib/apply.mjs bodyLines), the head
// and the tail literal, the entries block repeated once or more with any value in each
// placeholder.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { escapeWiki, parseTemplate } from './comment.mjs'

export const DEFAULT_DEBT_TEMPLATE = join('templates', 'debt.md')
export const ENTRY_VALUES = ['id', 'title', 'anchors', 'class', 'block']
const SHAPE = { states: ['description'], lists: ['entries'], scalars: [...ENTRY_VALUES, 'root'] }
const TOKEN = /\{\{\s*([#/]?)([a-z]+)\s*\}\}/g
const OPEN = /^\s*\{\{#entries\}\}\s*$/
const CLOSE = /^\s*\{\{\/entries\}\}\s*$/

// { head, entry, tail }: the lines before the entries block, inside it, and after it.
export function parseDebtTemplate(text, source) {
  const lines = parseTemplate(text, source, SHAPE).description
  const opens = lines.filter((l) => OPEN.test(l)).length
  if (opens !== 1) throw new Error(`${source}: ${opens === 0 ? 'no {{#entries}} block; the description lists the entries of the group' : 'a second {{#entries}} block'}`)
  const open = lines.findIndex((l) => OPEN.test(l))
  const close = lines.findIndex((l) => CLOSE.test(l))
  const head = lines.slice(0, open)
  const entry = lines.slice(open + 1, close)
  const tail = lines.slice(close + 1)
  for (const line of [...head, ...tail]) {
    for (const [, , name] of line.matchAll(TOKEN)) {
      if (name !== 'root') throw new Error(`${source}: {{${name}}} stands outside the entries block; only {{root}} may`)
    }
  }
  for (const line of entry) {
    if ([...line.matchAll(TOKEN)].some(([, kind]) => kind !== '')) throw new Error(`${source}: a block inside the entries block`)
  }
  if (!entry.some((l) => l.trim() !== '')) throw new Error(`${source}: the entries block is empty`)
  return { head, entry, tail }
}

// The template in force: the host's file named by config.debtTemplate, else the plugin's.
export function loadDebtTemplate({ root, pluginRoot, debtTemplate }) {
  const path = debtTemplate ? join(root, debtTemplate) : join(pluginRoot, DEFAULT_DEBT_TEMPLATE)
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new Error(`cannot read the debt template ${debtTemplate ?? DEFAULT_DEBT_TEMPLATE}`)
  }
  return parseDebtTemplate(text, debtTemplate ?? DEFAULT_DEBT_TEMPLATE)
}

const valuesOf = (e) => ({ id: e.id, title: e.title, anchors: e.anchors.join(', '), class: e.class, block: e.block })
const fill = (line, values) => line.replace(TOKEN, (_, __, name) => escapeWiki(values[name]))

// entries: [{ id, title, anchors, class, block }], in tree order; root: the tree's directory.
export function renderDebtDescription(template, { root, entries }) {
  const out = [
    ...template.head.map((l) => fill(l, { root })),
    ...entries.flatMap((e) => template.entry.map((l) => fill(l, { root, ...valuesOf(e) }))),
    ...template.tail.map((l) => fill(l, { root }))
  ]
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// One trimmed, non-blank template line as a pattern of that line alone, without its line end:
// {{root}} literal, any other placeholder any text on the line.
function linePattern(line, root) {
  let out = ''
  let last = 0
  for (const m of line.matchAll(TOKEN)) {
    out += escapeRe(line.slice(last, m.index))
    out += m[2] === 'root' ? escapeRe(escapeWiki(root)) : '[^\\n]*'
    last = m.index + m[0].length
  }
  return `${out}${escapeRe(line.slice(last))}`
}

const nonBlank = (lines) => lines.map((l) => l.trim()).filter(Boolean)
const patterns = (lines, root) => nonBlank(lines).map((l) => `${linePattern(l, root)}\\n`).join('')

// The shape every description this template renders has, for any non-empty list of entries.
export function debtShape(template, { root }) {
  return `^${patterns(template.head, root)}(?:${patterns(template.entry, root)})+${patterns(template.tail, root)}$`
}

// The shape of the description sync-debt wrote before the group template, one issue per entry:
// the entry's full title, its Anchors and Class lines, and the footer naming the tree's block
// index. Issues filed then are mirrors still, and an entry joining one must not wait forever.
export const PREVIOUS_SHAPE = '^[^\\n]*\\nAnchors: [^\\n]*\\nClass: [^\\n]*\\nMirrored from the technical debt tree: [^\\n]*\\n$'

// The markers of the block sync-debt owns in a description (lib/apply.mjs mergeBlock): `start`
// the template's first non-blank head line as rendered (a description line equal to it opens the
// block), `end` a pattern of its last non-blank tail line (tested on one trimmed line, it closes
// the block), `whole` the previous one-entry shape (such a description is replaced whole). A
// person's text above or below the block stays. A template whose head or tail is blank has no
// markers and is refused.
//
// The last line must be unique: mergeBlock closes the block at the first later line `end`
// matches, so a line of the block that can render as the last line would close it early, and
// the rest of the old block would stay below as a person's text, one more copy each run. The
// last line holds no placeholder but {{root}} (parseDebtTemplate), so it renders as one fixed
// line. Refused: a head line or an earlier tail line that renders as that line, and an entry
// line that can render as it for some values (the line's own pattern, each placeholder any text
// on the line, empty included, matches it).
export function blockMarkers(template, { root }) {
  const head = nonBlank(template.head)
  const tail = nonBlank(template.tail)
  const refuse = (where, which) => {
    throw new Error(`the debt template has no non-blank line ${where} its entries block; its ${which} line marks the block sync-debt owns in a description`)
  }
  if (head.length === 0) refuse('above', 'first')
  if (tail.length === 0) refuse('below', 'last')
  const last = fill(tail.at(-1), { root }).trim()
  const rendersAsLast = (line) => new RegExp(`^${linePattern(line, root)}$`).test(last)
  const clash = [...head, ...nonBlank(template.entry), ...tail.slice(0, -1)].find(rendersAsLast)
  if (clash !== undefined) {
    throw new Error(`the debt template's last line below the entries block ("${last}") is not unique: the line "${clash}" can render as it, and the block sync-debt owns would end there; make the last line one no other template line renders as`)
  }
  return { start: fill(head[0], { root }).trim(), end: `^${linePattern(tail.at(-1), root)}$`, whole: PREVIOUS_SHAPE }
}
