# Documentation site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Publish `docs/guide/` as a Starlight site on GitHub Pages.

**Architecture:** A dependency-free sync script converts the guide into Starlight's content
directory and writes the sidebar; an Astro project in `site/` builds it; a GitHub Actions
workflow deploys it on a release tag.

**Tech Stack:** Node 24, `astro` 7.5.3, `@astrojs/starlight` 0.43.4, `node:test`,
`withastro/action` v6, `actions/deploy-pages` v5.

**Spec:** `docs/iterations/35-docs-site.md`

**Execution:** native, chosen by the developer's delegation (2026-12-22).

## Global Constraints

- `docs/guide/` stays the only source of the pages; nothing in it is moved or rewritten.
- The repository root gets no npm dependency; the sync script imports only `node:` modules.
- `site: 'https://romant094.github.io'`, `base: '/agentic-dev-flow'`.
- The generated `site/src/content/docs/` and `site/src/sidebar.json` are not committed.

## Review Focus

1. A link with an `#anchor` to another page keeps the anchor after the rewrite.
2. A `](...)` inside a fenced code block is left as it is.
3. A link to a directory or a file outside the guide becomes a GitHub link at the given ref.
4. A page that the section map does not name stops the sync, so the sidebar never drops a page.
5. A title with backticks (`` # `adf-jira` ``) becomes plain text in the frontmatter.

---

### Task 1: The sync script

**Files:**
- Create: `site/scripts/sync-guide.mjs`
- Test: `site/scripts/__tests__/sync-guide.spec.mjs`
- Modify: `package.json` (the `test` script takes `site/scripts/__tests__/*.spec.mjs`)

**Interfaces:**
- Produces: `slugOf(path)`, `convertPage({ path, text, pages, base, repo, ref, exists })`
  → `{ outPath, title, text }`, `buildSidebar({ mapText, pages, titles })` → Starlight sidebar
  array, `syncGuide({ root, ref, write })` → `{ pages, sidebar }`.

- [ ] Step 1: Write the tests for the five Review Focus lines, the title, the `editUrl`, the
  README → index mapping, a broken link, the sidebar groups and order, and a run over the real guide.
- [ ] Step 2: Run them; expect a failure on the missing module.
- [ ] Step 3: Write `sync-guide.mjs`.
- [ ] Step 4: Run `npm test`; expect a pass.
- [ ] Step 5: Commit.

### Task 2: The Astro project

**Files:**
- Create: `site/package.json`, `site/package-lock.json`, `site/astro.config.mjs`,
  `site/src/content.config.ts`, `site/.gitignore`, `site/tsconfig.json`

- [ ] Step 1: Write the files; `npm install` in `site/` with Node 24.
- [ ] Step 2: `npm run build` in `site/`; expect 42 pages and a search index.
- [ ] Step 3: Open the built site with `astro preview`, check the sidebar, a link with an anchor,
  a link to GitHub, the search and "Edit page".
- [ ] Step 4: Commit.

### Task 3: Deploy and links

**Files:**
- Create: `.github/workflows/docs.yml`
- Modify: `README.md` (a link to the site), `docs/roadmap.md` (row 35)

- [ ] Step 1: Write the workflow.
- [ ] Step 2: Run `npm test`; expect a pass.
- [ ] Step 3: Commit.

### Task 4: The translation widget

**Files:**
- Create: `site/src/translate/core.mjs` (markers, parse check, hash; no DOM),
  `site/src/translate/page.mjs` (DOM walk, Translator API, cache, widget state),
  `site/src/components/SocialIcons.astro`
- Test: `site/scripts/__tests__/translate-core.spec.mjs`
- Modify: `site/astro.config.mjs` (`components.SocialIcons`), `package.json` is unchanged
  (the glob covers the new spec)

**Interfaces:**
- `toMarked(nodes)` → string; `fromMarked(text, { atoms, wraps })` → nodes or `null`;
  `hash(text)` → string. A node is `{ t: 'text', v }`, `{ t: 'atom', id }` or
  `{ t: 'wrap', id, children }`.

- [ ] Step 1: Tests: round trip, a lost marker, a doubled marker, a crossed nesting, text around
  markers, the hash is stable.
- [ ] Step 2: Write `core.mjs`; run the tests.
- [ ] Step 3: Write `page.mjs` and the component; build; check that the widget is hidden with no
  `Translator`.
- [ ] Step 4: Commit.
