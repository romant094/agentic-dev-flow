import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSidebar, convertPage, slugOf, syncGuide } from '../sync-guide.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

const opts = {
  pages: new Set(['README.md', 'cycle/README.md', 'cycle/apply.md', 'plugins/adf-jira.md']),
  base: '/b',
  repo: 'o/r',
  ref: 'v1.2.3',
  stat: (p) => ({ 'README.md': 'file', 'plugins/adf/contract/README.md': 'file', plugins: 'dir' })[p],
}

const page = (body, title = '# Apply') => `<!-- sources:\n- plugins/adf/**\n-->\n\n${title}\n\n${body}\n`

test('slugOf maps a README to its directory', () => {
  assert.equal(slugOf('README.md'), '')
  assert.equal(slugOf('cycle/README.md'), 'cycle')
  assert.equal(slugOf('cycle/apply.md'), 'cycle/apply')
})

test('the sources comment and the H1 go; the title and editUrl go to the frontmatter', () => {
  const out = convertPage({ ...opts, path: 'cycle/apply.md', text: page('Text.') })
  assert.equal(out.outPath, 'cycle/apply.md')
  assert.equal(out.title, 'Apply')
  assert.ok(out.text.startsWith('---\ntitle: "Apply"\neditUrl: "https://github.com/o/r/edit/main/docs/guide/cycle/apply.md"\n---\n'))
  assert.ok(!out.text.includes('sources:'))
  assert.ok(!out.text.includes('# Apply'))
  assert.ok(out.text.includes('Text.'))
})

test('a title with backticks becomes plain text', () => {
  const out = convertPage({ ...opts, path: 'plugins/adf-jira.md', text: page('x', '# `adf-jira`') })
  assert.equal(out.title, 'adf-jira')
})

test('a README becomes the index of its directory', () => {
  assert.equal(convertPage({ ...opts, path: 'cycle/README.md', text: page('x') }).outPath, 'cycle/index.md')
  assert.equal(convertPage({ ...opts, path: 'README.md', text: page('x') }).outPath, 'index.md')
})

test('a link to a page becomes its site URL and keeps the anchor', () => {
  const out = convertPage({ ...opts, path: 'cycle/apply.md', text: page('[a](README.md#rounds) [b](../plugins/adf-jira.md) [c](../README.md)') })
  assert.ok(out.text.includes('[a](/b/cycle/#rounds)'))
  assert.ok(out.text.includes('[b](/b/plugins/adf-jira/)'))
  assert.ok(out.text.includes('[c](/b/)'))
})

test('a link outside the guide becomes a GitHub link at the ref', () => {
  const out = convertPage({ ...opts, path: 'cycle/apply.md', text: page('[a](../../../README.md#install) [b](../../../plugins/adf/contract/README.md) [c](../../../plugins/)') })
  assert.ok(out.text.includes('[a](https://github.com/o/r/blob/v1.2.3/README.md#install)'))
  assert.ok(out.text.includes('[b](https://github.com/o/r/blob/v1.2.3/plugins/adf/contract/README.md)'))
  assert.ok(out.text.includes('[c](https://github.com/o/r/tree/v1.2.3/plugins)'))
})

test('external links, anchors and fenced code stay', () => {
  const body = '[x](https://a.b/c.md) [y](#here)\n\n```md\n[z](nowhere.md)\n```'
  const out = convertPage({ ...opts, path: 'cycle/apply.md', text: page(body) })
  assert.ok(out.text.includes('[x](https://a.b/c.md) [y](#here)'))
  assert.ok(out.text.includes('[z](nowhere.md)'))
})

test('a broken link stops the sync', () => {
  assert.throws(() => convertPage({ ...opts, path: 'cycle/apply.md', text: page('[a](missing.md)') }), /cycle\/apply\.md: broken link missing\.md/)
})

test('a page with no H1 stops the sync', () => {
  assert.throws(() => convertPage({ ...opts, path: 'cycle/apply.md', text: 'no title' }), /no `# ` title/)
})

const mapText = `# Guide

## Section map

- [Install](getting-started/install.md)
- [The main cycle](cycle/README.md)
- [/adf:apply](cycle/apply.md)
- [Update](update.md)
- [The tracker role](extension-points/contract/tracker.md)

## Next
- [Not in the map](other.md)
`
const titles = { 'cycle/README.md': 'The cycle' }

test('the sidebar follows the section map, grouped by directory', () => {
  const pages = ['README.md', 'getting-started/install.md', 'cycle/README.md', 'cycle/apply.md', 'update.md', 'extension-points/contract/tracker.md', 'extension-points/README.md']
  const sidebar = buildSidebar({
    mapText: mapText.replace('- [Update]', '- [Points](extension-points/README.md)\n- [Update]'),
    pages,
    titles: { ...titles, 'extension-points/README.md': 'Extension points' },
  })
  assert.deepEqual(sidebar, [
    { label: 'Home', slug: 'index' },
    { label: 'Getting started', items: [{ label: 'Install', slug: 'getting-started/install' }] },
    { label: 'The cycle', items: [{ label: 'Overview', slug: 'cycle' }, { label: '/adf:apply', slug: 'cycle/apply' }] },
    { label: 'Extension points', items: [{ label: 'Overview', slug: 'extension-points' }, { label: 'The tracker role', slug: 'extension-points/contract/tracker' }] },
    { label: 'Update', slug: 'update' },
  ])
})

test('a page the section map does not name stops the sync', () => {
  const pages = ['README.md', 'getting-started/install.md', 'cycle/README.md', 'cycle/apply.md', 'update.md', 'extension-points/contract/tracker.md', 'lost.md']
  assert.throws(() => buildSidebar({ mapText, pages, titles }), /lost\.md is not in the section map/)
})

test('a map entry with no page stops the sync', () => {
  assert.throws(() => buildSidebar({ mapText, pages: ['README.md', 'cycle/README.md'], titles }), /section map names getting-started\/install\.md, which is no page/)
})

test('a directory with no README and no fixed label stops the sync', () => {
  const text = '## Section map\n\n- [X](odd/x.md)\n'
  assert.throws(() => buildSidebar({ mapText: text, pages: ['README.md', 'odd/x.md'], titles: {} }), /no label for the directory odd/)
})

test('the real guide converts with every link resolved', () => {
  const { pages, sidebar } = syncGuide({ root: repoRoot, ref: 'main', write: false })
  assert.ok(pages.length >= 40)
  const slugs = JSON.stringify(sidebar).match(/"slug":"[^"]*"/g)
  assert.equal(slugs.length, pages.length)
})

test('the sync takes the ADF version from the marketplace', () => {
  const { version } = syncGuide({ root: repoRoot, ref: 'main', write: false })
  const marketplace = JSON.parse(readFileSync(join(repoRoot, '.claude-plugin/marketplace.json'), 'utf8'))
  assert.equal(version, marketplace.metadata.version)
  assert.match(version, /^\d+\.\d+\.\d+$/)
})
