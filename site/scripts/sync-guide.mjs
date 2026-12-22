#!/usr/bin/env node
// Converts the user guide in docs/guide/ into the content of the Starlight site in site/.
// Run by `npm run dev` and `npm run build` in site/; its unit tests run in the root `npm test`.
//
// For each page: the `<!-- sources: ... -->` comment and the first `# ` title go, the title and the
// page's GitHub edit link go to the frontmatter, a directory's README.md becomes its index.md, a
// link to a page becomes the page's site URL, and a link to another file of the repository becomes
// a GitHub link at `--ref`. A broken link stops the sync.
//
// The sidebar comes from the `## Section map` of docs/guide/README.md: one group per directory,
// in the map's order. A page the map does not name, or a map entry with no page, stops the sync.
//
// It also writes site/src/version.json: the ADF version (`metadata.version` of
// .claude-plugin/marketplace.json), which the header shows.
//
// Usage: node scripts/sync-guide.mjs [--ref <git ref>]   (default ref: main)
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BASE = '/agentic-dev-flow'
export const REPO = 'romant094/agentic-dev-flow'
const GUIDE = 'docs/guide'

// The label of a directory that has no README.md of its own.
export const DIR_LABELS = { 'getting-started': 'Getting started', concepts: 'Concepts', projects: 'Projects' }

const external = /^(?:[a-z][a-z0-9+.-]*:|#)/i
const fence = /^\s*(```|~~~)/

export function slugOf(path) {
  if (path === 'README.md') return ''
  return path.replace(/(?:^|\/)README\.md$/, '').replace(/\.md$/, '')
}

function urlOf(base, path) {
  const slug = slugOf(path)
  return slug ? `${base}/${slug}/` : `${base}/`
}

function rewriteLink(target, { path, pages, base, repo, ref, stat }) {
  if (external.test(target)) return target
  const hash = target.indexOf('#')
  const file = hash === -1 ? target : target.slice(0, hash)
  const anchor = hash === -1 ? '' : target.slice(hash)
  const repoPath = posix.normalize(posix.join(GUIDE, posix.dirname(path), file)).replace(/\/$/, '')
  if (repoPath.startsWith('..')) throw new Error(`${path}: broken link ${target}`)
  if (repoPath.startsWith(`${GUIDE}/`)) {
    const rel = repoPath.slice(GUIDE.length + 1)
    if (pages.has(rel)) return urlOf(base, rel) + anchor
    if (pages.has(`${rel}/README.md`)) return urlOf(base, `${rel}/README.md`) + anchor
  }
  const kind = stat(repoPath)
  if (kind === 'file') return `https://github.com/${repo}/blob/${ref}/${repoPath}${anchor}`
  if (kind === 'dir') return `https://github.com/${repo}/tree/${ref}/${repoPath}${anchor}`
  throw new Error(`${path}: broken link ${target}`)
}

export function convertPage({ path, text, pages, base, repo, ref, stat }) {
  let body = text.replace(/^\s*<!--\s*sources:[\s\S]*?-->\s*/, '')
  const match = /^# (.+)$/m.exec(body)
  if (!match) throw new Error(`${path}: no \`# \` title`)
  const title = match[1].replace(/`/g, '').trim()
  body = (body.slice(0, match.index) + body.slice(match.index + match[0].length)).replace(/^\s+/, '')

  let fenced = false
  body = body
    .split('\n')
    .map((line) => {
      if (fence.test(line)) {
        fenced = !fenced
        return line
      }
      if (fenced) return line
      return line.replace(/\]\(([^)\s]+)([^)]*)\)/g, (_, target, rest) => `](${rewriteLink(target, { path, pages, base, repo, ref, stat })}${rest})`)
    })
    .join('\n')

  const editUrl = `https://github.com/${repo}/edit/main/${GUIDE}/${path}`
  const outPath = path.replace(/(^|\/)README\.md$/, '$1index.md')
  const front = `---\ntitle: ${JSON.stringify(title)}\neditUrl: ${JSON.stringify(editUrl)}\n---\n\n`
  return { outPath, title, text: front + body }
}

function sectionMap(mapText) {
  const start = mapText.search(/^## Section map\s*$/m)
  if (start === -1) throw new Error('docs/guide/README.md has no `## Section map`')
  const rest = mapText.slice(start).split('\n').slice(1)
  const end = rest.findIndex((line) => /^## /.test(line))
  return (end === -1 ? rest : rest.slice(0, end))
    .map((line) => /^\s*-\s+\[([^\]]+)\]\(([^)#\s]+)\)/.exec(line))
    .filter(Boolean)
    .map(([, label, path]) => ({ label, path: posix.normalize(path) }))
}

export function buildSidebar({ mapText, pages, titles }) {
  const entries = sectionMap(mapText)
  const named = new Set(entries.map((e) => e.path))
  for (const e of entries) if (!pages.includes(e.path)) throw new Error(`the section map names ${e.path}, which is no page`)
  for (const p of pages) if (p !== 'README.md' && !named.has(p)) throw new Error(`${p} is not in the section map`)

  const sidebar = [{ label: 'Home', slug: 'index' }]
  const groups = new Map()
  for (const { label, path } of entries) {
    if (!path.includes('/')) {
      sidebar.push({ label, slug: slugOf(path) })
      continue
    }
    const dir = path.split('/')[0]
    let group = groups.get(dir)
    if (!group) {
      const groupLabel = titles[`${dir}/README.md`] ?? DIR_LABELS[dir]
      if (!groupLabel) throw new Error(`no label for the directory ${dir}: add a README.md or a DIR_LABELS entry`)
      group = { label: groupLabel, items: [] }
      groups.set(dir, group)
      sidebar.push(group)
    }
    const item = { label: path === `${dir}/README.md` ? 'Overview' : label, slug: slugOf(path) }
    if (path === `${dir}/README.md`) group.items.unshift(item)
    else group.items.push(item)
  }
  return sidebar
}

function listPages(dir, rel = '') {
  const out = []
  for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listPages(dir, path))
    else if (entry.name.endsWith('.md')) out.push(path)
  }
  return out.sort()
}

export function syncGuide({ root, ref = 'main', write = true }) {
  const guide = join(root, GUIDE)
  const paths = listPages(guide)
  const pages = new Set(paths)
  const stat = (p) => {
    try {
      return statSync(join(root, p)).isDirectory() ? 'dir' : 'file'
    } catch {
      return undefined
    }
  }
  const converted = paths.map((path) =>
    ({ path, ...convertPage({ path, text: readFileSync(join(guide, path), 'utf8'), pages, base: BASE, repo: REPO, ref, stat }) }))
  const titles = Object.fromEntries(converted.map((c) => [c.path, c.title]))
  const sidebar = buildSidebar({ mapText: readFileSync(join(guide, 'README.md'), 'utf8'), pages: paths, titles })

  const version = JSON.parse(readFileSync(join(root, '.claude-plugin/marketplace.json'), 'utf8')).metadata?.version
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error(`.claude-plugin/marketplace.json: metadata.version ${version} is not x.y.z`)

  if (write) {
    const out = join(root, 'site/src/content/docs')
    rmSync(out, { recursive: true, force: true })
    for (const page of converted) {
      mkdirSync(dirname(join(out, page.outPath)), { recursive: true })
      writeFileSync(join(out, page.outPath), page.text)
    }
    writeFileSync(join(root, 'site/src/sidebar.json'), `${JSON.stringify(sidebar, null, 2)}\n`)
    writeFileSync(join(root, 'site/src/version.json'), `${JSON.stringify({ version, url: `https://github.com/${REPO}/blob/v${version}/CHANGELOG.md` }, null, 2)}\n`)
  }
  return { pages: converted, sidebar, version }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--ref')
  const ref = i === -1 ? 'main' : process.argv[i + 1]
  if (!ref) {
    console.error('--ref needs a value')
    process.exit(1)
  }
  try {
    const { pages, version } = syncGuide({ root: join(dirname(fileURLToPath(import.meta.url)), '..', '..'), ref })
    console.log(`sync-guide: ${pages.length} pages at ref ${ref}, ADF ${version}`)
  } catch (error) {
    console.error(`sync-guide: ${error.message}`)
    process.exit(1)
  }
}
