import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const skillText = (name) => readFileSync(join(root, 'skills', name, 'SKILL.md'), 'utf8')

describe('skill texts', () => {
  it('task, epic, bulk, comment and sync-debt read the link table', () => {
    for (const name of ['task', 'epic', 'bulk', 'comment', 'sync-debt']) {
      assert.match(skillText(name), /references\/links\.md/, name)
    }
    const table = readFileSync(join(root, 'references', 'links.md'), 'utf8')
    for (const word of ['Blocks', 'Duplicate', 'Relates', 'inwardIssue', 'linkTypes', 'conventions.md']) {
      assert.ok(table.includes(word), word)
    }
  })

  it('task and epic set priority and assignee by conventions.md', () => {
    for (const name of ['task', 'epic']) {
      const text = skillText(name)
      assert.ok(text.includes('"priority": { "name":'), `${name} plan example`)
      assert.match(text, /priority[^\n]*`conventions\.md`|`conventions\.md`[^\n]*priority/, `${name} priority`)
      assert.match(text, /assignee[^\n]*`conventions\.md`|`conventions\.md`[^\n]*assignee/, `${name} assignee`)
    }
  })

  it('setup step 4 asks for the debt epic, the priority rule, the assignee of a new issue, the link mapping and the consolidation resolution', () => {
    const text = skillText('setup')
    const step = text.slice(text.indexOf('## Step 4'), text.indexOf('## Step 5'))
    for (const re of [/debt epic/i, /priority rule/i, /assignee of a new issue/i, /link type mapping/i, /consolidation resolution/i]) {
      assert.match(step, re)
    }
  })

  it('worklog reads conventions.md before local.md, and local.md wins on a point both cover', () => {
    const text = skillText('worklog')
    const opening = text.slice(0, text.indexOf('## Step 1'))
    assert.ok(opening.indexOf('conventions.md') >= 0)
    assert.ok(opening.indexOf('conventions.md') < opening.indexOf('local.md'))
    assert.match(text, /`local\.md` wins/)
  })

  it('versions runs the scripts, renders before confirming, and reads conventions.md but not local.md', () => {
    const text = skillText('versions')
    for (const word of ['profile.mjs" --skill versions', 'versions.mjs" list', 'versions.mjs" plan', 'apply-plan.mjs', '--confirm', '`conventions.md`']) {
      assert.ok(text.includes(word), word)
    }
    assert.match(text, /Do not read `local\.md`/)
    assert.match(text, /Delete, archive or merge a version/)
  })

  it('setup states the layer order under its layer table', () => {
    const text = skillText('setup')
    const afterTable = text.slice(text.indexOf('| Personal preferences |'))
    const order = afterTable.slice(0, afterTable.indexOf('## Step 1'))
    assert.match(order, /`conventions\.md` comes first/)
    assert.match(order, /`local\.md` may override a team rule/)
  })

  it('every skill description ends its triggers with the any-language note', () => {
    const names = readdirSync(join(root, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
    assert.ok(names.length >= 7)
    for (const name of names) {
      const description = skillText(name).match(/^description: (.*)$/m)[1]
      assert.ok(description.endsWith('Triggers may be phrased in any language.'), name)
    }
  })
})
