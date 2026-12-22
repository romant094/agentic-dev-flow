// The pure part of the page translation: a block of the page as text with markers, and back.
//
// A block is a list of nodes: `{ t: 'text', v }`, `{ t: 'atom', id }` for an element kept as is
// (code, an image, a nested list), and `{ t: 'wrap', id, children }` for an inline element whose
// text is translated (a link, emphasis). An atom is written `⟦id⟧`; a wrap `⟦id⟧…⟦/id⟧`.
// `fromMarked` accepts a translation only when it holds every marker once, properly nested.

export function toMarked(nodes) {
  return nodes
    .map((n) => (n.t === 'text' ? n.v : n.t === 'atom' ? `⟦${n.id}⟧` : `⟦${n.id}⟧${toMarked(n.children)}⟦/${n.id}⟧`))
    .join('')
}

const marker = /⟦\s*(\/?)\s*(\d+)\s*⟧/g

export function fromMarked(text, { atoms, wraps }) {
  const root = []
  const stack = [{ id: null, children: root }]
  const seen = new Set()
  let last = 0
  const pushText = (v) => {
    if (v) stack[stack.length - 1].children.push({ t: 'text', v })
  }
  for (const m of text.matchAll(marker)) {
    pushText(text.slice(last, m.index))
    last = m.index + m[0].length
    const id = Number(m[2])
    const top = stack[stack.length - 1]
    if (m[1]) {
      if (top.id !== id) return null
      stack.pop()
      continue
    }
    if (seen.has(id)) return null
    seen.add(id)
    if (atoms.has(id)) top.children.push({ t: 'atom', id })
    else if (wraps.has(id)) {
      const node = { t: 'wrap', id, children: [] }
      top.children.push(node)
      stack.push(node)
    } else return null
  }
  pushText(text.slice(last))
  if (stack.length !== 1) return null
  if (seen.size !== atoms.size + wraps.size) return null
  return root
}

// FNV-1a, 32 bits, in base 36: the cache key of a block's text.
export function hash(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}
