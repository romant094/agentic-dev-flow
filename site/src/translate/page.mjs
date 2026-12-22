// The page translation in the reader's browser, through the browser's Translator API.
// The widget (components/SocialIcons.astro) stays hidden where the API is missing.
// The chosen language is kept in localStorage and applied on every page; each translated block is
// cached in localStorage. English reloads the page, which shows the original.
// An inline element (a link, emphasis) is one marker in its block's sentence, and its own text is
// translated apart: paired markers let the model drop or change the words inside them.
import { fromMarked, hash, toMarked } from './core.mjs'

export const LANGS = [
  ['en', 'English'],
  ['ru', 'Русский'],
  ['es', 'Español'],
  ['de', 'Deutsch'],
  ['fr', 'Français'],
  ['pt', 'Português'],
  ['it', 'Italiano'],
  ['zh', '中文'],
  ['ja', '日本語'],
  ['ko', '한국어'],
]

const LANG_KEY = 'adf-lang'
const CACHE_PREFIX = 'adf-tr2:'
const OLD_CACHE_PREFIX = 'adf-tr:'
const BLOCKS = [
  'h1#_top',
  '.sl-markdown-content :is(p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, summary)',
  'starlight-toc a',
  'mobile-starlight-toc a',
  '#starlight__on-this-page',
  'nav.sidebar a > span',
  'nav.sidebar .group-label > span',
  '.pagination-links a > span',
  '.meta a',
].join(', ')
// A name that stays as it is: a command (`/adf:apply`) or a plugin (`adf-jira`).
const NAME = /^\/?[a-z0-9]+(?:[:-][a-z0-9-]+)+$/
// Elements kept as they are: code, media, and nested blocks (translated as blocks of their own).
const ATOMS = new Set(['CODE', 'KBD', 'PRE', 'SAMP', 'IMG', 'SVG', 'BR', 'UL', 'OL', 'DL', 'TABLE', 'P', 'DIV', 'BLOCKQUOTE', 'FIGURE', 'DETAILS', 'INPUT', 'BUTTON'])
const letter = /\p{L}/u

const widgets = []
let state = { running: false, translated: null }

function store(action, key, value) {
  try {
    if (action === 'get') return localStorage.getItem(key)
    if (action === 'remove') return localStorage.removeItem(key)
    localStorage.setItem(key, value)
  } catch {
    if (action !== 'set') return null
    // Full: drop the cached translations and try once more.
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k)
      localStorage.setItem(key, value)
    } catch {}
  }
  return null
}

function show(text, { button = false } = {}) {
  for (const w of widgets) {
    w.status.textContent = text
    w.button.hidden = !button
  }
}

function setSelect(lang) {
  for (const w of widgets) w.select.value = lang
}

function model(el) {
  const keep = new Map()
  const inline = []
  let next = 0
  const nodes = [...el.childNodes].flatMap((n) => {
    if (n.nodeType === Node.TEXT_NODE) return [{ t: 'text', v: n.nodeValue }]
    if (n.nodeType !== Node.ELEMENT_NODE) return []
    const id = next++
    keep.set(id, n)
    const kept = ATOMS.has(n.tagName.toUpperCase()) || n.getAttribute('translate') === 'no' || n.classList.contains('sr-only')
    if (!kept) inline.push(n)
    return [{ t: 'atom', id }]
  })
  return { nodes, keep, atoms: new Set(keep.keys()), wraps: new Set(), inline }
}

function build(nodes, keep) {
  const fragment = document.createDocumentFragment()
  for (const n of nodes) {
    if (n.t === 'text') fragment.append(n.v)
    else if (n.t === 'atom') fragment.append(keep.get(n.id))
    else {
      const shell = keep.get(n.id).cloneNode(false)
      shell.append(build(n.children, keep))
      fragment.append(shell)
    }
  }
  return fragment
}

async function translateText(translator, lang, text) {
  const key = `${CACHE_PREFIX}${lang}:${hash(text)}`
  const cached = store('get', key)
  if (cached !== null) return cached
  let out = await translator.translate(text)
  // The model sometimes returns its input; try once more, then sentence by sentence.
  if (out === text) out = await translator.translate(text)
  if (out === text) {
    const sentences = text.split(/(?<=[.!?;:])\s+/)
    if (sentences.length > 1) out = (await Promise.all(sentences.map((x) => translator.translate(x)))).join(' ')
  }
  if (out !== text) store('set', key, out)
  return out
}

// Fallback: each text node alone, outside code.
async function translateNodes(translator, lang, el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('code, kbd, pre, samp, [translate="no"]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  const texts = []
  while (walker.nextNode()) if (letter.test(walker.currentNode.nodeValue)) texts.push(walker.currentNode)
  for (const node of texts) {
    const lead = node.nodeValue.match(/^\s*/)[0]
    const tail = node.nodeValue.match(/\s*$/)[0]
    try {
      node.nodeValue = lead + (await translateText(translator, lang, node.nodeValue.trim())) + tail
    } catch {}
  }
}

async function translateBlock(translator, lang, el) {
  const { nodes, keep, atoms, wraps, inline } = model(el)
  for (const child of inline) await translateBlock(translator, lang, child)
  const marked = toMarked(nodes)
  const plain = marked.replace(/⟦\/?\d+⟧/g, '').trim()
  if (!letter.test(plain) || NAME.test(plain)) return
  try {
    const out = fromMarked(await translateText(translator, lang, marked.trim()), { atoms, wraps })
    if (out) {
      const lead = marked.match(/^\s*/)[0]
      const tail = marked.match(/\s*$/)[0]
      el.replaceChildren(lead, build(out, keep), tail)
      return
    }
  } catch {}
  await translateNodes(translator, lang, el)
}

async function run(lang) {
  if (state.running) return
  if (state.translated && state.translated !== lang) {
    location.reload()
    return
  }
  state.running = true
  try {
    const options = { sourceLanguage: 'en', targetLanguage: lang }
    let availability
    try {
      availability = await Translator.availability(options)
    } catch {
      availability = 'unavailable'
    }
    if (availability === 'unavailable') {
      store('remove', LANG_KEY)
      setSelect('en')
      show('This language is not available in your browser.')
      return
    }
    if (availability !== 'available' && !navigator.userActivation?.isActive) {
      show('', { button: true })
      return
    }
    let translator
    try {
      translator = await Translator.create({
        ...options,
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => show(`Downloading ${Math.round(e.loaded * 100)}%`))
        },
      })
    } catch (error) {
      if (error?.name === 'NotAllowedError') show('', { button: true })
      else show('Translation failed.')
      return
    }
    // Outer blocks first; an inline element inside a block is translated with its block.
    const blocks = [...document.querySelectorAll(BLOCKS)].filter((el) => !el.closest('pre, .expressive-code, adf-translate'))
    for (const [i, el] of blocks.entries()) {
      show(`Translating ${i + 1}/${blocks.length}`)
      await translateBlock(translator, lang, el)
    }
    translator.destroy?.()
    document.documentElement.lang = lang
    state.translated = lang
    show('')
  } finally {
    state.running = false
  }
}

export function init(root) {
  if (!('Translator' in self)) return
  const w = { select: root.querySelector('select'), button: root.querySelector('button'), status: root.querySelector('[data-status]') }
  for (const [code, label] of LANGS) w.select.append(new Option(label, code))
  widgets.push(w)
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(OLD_CACHE_PREFIX)) localStorage.removeItem(k)
  } catch {}
  root.hidden = false
  const saved = store('get', LANG_KEY) || 'en'
  w.select.value = LANGS.some(([code]) => code === saved) ? saved : 'en'
  w.select.addEventListener('change', () => {
    const lang = w.select.value
    setSelect(lang)
    if (lang === 'en') {
      store('remove', LANG_KEY)
      if (state.translated) location.reload()
      return
    }
    store('set', LANG_KEY, lang)
    run(lang)
  })
  w.button.addEventListener('click', () => run(w.select.value))
}

export function start() {
  const saved = store('get', LANG_KEY)
  if (widgets.length && saved && saved !== 'en') run(saved)
}
