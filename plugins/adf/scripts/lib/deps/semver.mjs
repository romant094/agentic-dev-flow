// Semver 2.0 precedence, and the one question the plan asks of OSV ranges: the lowest fixed
// version above an installed one.
export function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim())
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] } : null
}

const cmpId = (a, b) => {
  const na = /^\d+$/.test(a)
  const nb = /^\d+$/.test(b)
  if (na && nb) return Math.sign(+a - +b)
  if (na !== nb) return na ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

export function compare(a, b) {
  const x = parse(a)
  const y = parse(b)
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return Math.sign(x[k] - y[k])
  if (!x.pre.length || !y.pre.length) return x.pre.length ? -1 : y.pre.length ? 1 : 0
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (x.pre[i] === undefined) return -1
    if (y.pre[i] === undefined) return 1
    const c = cmpId(x.pre[i], y.pre[i])
    if (c) return c
  }
  return 0
}

export function kindOf(from, to) {
  const a = parse(from)
  const b = parse(to)
  if (b.major > a.major) return 'major'
  if (a.major === 0 && b.minor > a.minor) return 'major'
  // A caret range pins 0.0.x: a patch step there is a major one.
  if (a.major === 0 && a.minor === 0 && b.patch > a.patch) return 'major'
  return b.minor > a.minor ? 'minor' : 'patch'
}

// The events of one OSV range as the OSV reference pseudocode reads them
// (https://ossf.github.io/osv-schema/, "Evaluation"): sorted by version, `introduced: "0"` first,
// an `introduced` before an end at the same version. The schema only recommends sorted events.
// An event whose version is not semver is dropped. `limits` are the `limit` versions; `*` is no
// limit.
const ORDER = { introduced: 0, last_affected: 1, fixed: 2 }
function eventsOf(events) {
  const sorted = []
  const limits = []
  for (const e of events ?? []) {
    if (e?.limit !== undefined) {
      if (e.limit === '*' || parse(e.limit) !== null) limits.push(e.limit)
      continue
    }
    const kind = ['introduced', 'fixed', 'last_affected'].find((k) => e?.[k] !== undefined)
    if (kind === undefined) continue
    const at = e[kind]
    if (!(kind === 'introduced' && at === '0') && parse(at) === null) continue
    sorted.push({ kind, at })
  }
  const low = (v) => (v === '0' ? '0.0.0-0' : v)
  sorted.sort((a, b) => compare(low(a.at), low(b.at)) || ORDER[a.kind] - ORDER[b.kind])
  return { sorted, limits }
}

// The OSV `BeforeLimits`: with no limit (an implicit `*`), true; else true when the version is
// below at least one limit.
const beforeLimits = (version, limits) => limits.length === 0 || limits.some((l) => l === '*' || compare(version, l) < 0)

// Whether one OSV range's events put a version inside an affected interval: the OSV reference
// walk over the sorted events, from an `introduced` up to its `fixed` (excluded) or
// `last_affected` (included); an interval with no end stays open; a version at or above every
// `limit` is outside.
export function affects(version, events) {
  const { sorted, limits } = eventsOf(events)
  if (!beforeLimits(version, limits)) return false
  let vulnerable = false
  for (const e of sorted) {
    if (e.kind === 'introduced' && (e.at === '0' || compare(version, e.at) >= 0)) vulnerable = true
    else if (e.kind === 'fixed' && compare(version, e.at) >= 0) vulnerable = false
    else if (e.kind === 'last_affected' && compare(version, e.at) > 0) vulnerable = false
  }
  return vulnerable
}

// The fix of the interval that holds the installed version: the first end event above it, when
// that end is a `fixed`; null when the range does not hold the version or its interval ends at a
// `last_affected` or not at all.
export function lowestFixed(installed, events) {
  if (!affects(installed, events)) return null
  const { sorted } = eventsOf(events)
  const end = sorted.find((e) => (e.kind === 'fixed' && compare(e.at, installed) > 0) || (e.kind === 'last_affected' && compare(e.at, installed) >= 0))
  return end?.kind === 'fixed' ? end.at : null
}

// Whether a version satisfies an npm range (node-semver syntax for releases): `||` sets of
// space-separated comparators, `<`, `<=`, `>`, `>=`, `=`, x-ranges (`1.x`, `1`, `*`, ''),
// hyphens (`1.0.0 - 1.2`), carets and tildes. A range it cannot read is false.
const PARTIAL = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-[0-9A-Za-z.-]+)?$/

function partialOf(text) {
  const m = PARTIAL.exec(text)
  if (!m) return null
  const nums = [m[1], m[2], m[3]].map((x) => (x === undefined || /^[xX*]$/.test(x) ? null : Number(x)))
  const known = nums.indexOf(null) === -1 ? 3 : nums.indexOf(null)
  if (nums.slice(known).some((x) => x !== null)) return null
  return { nums, known }
}

// [lower inclusive, upper exclusive] of a partial version: 1.2 is [1.2.0, 1.3.0).
const low = ({ nums, known }) => [0, 1, 2].map((i) => (i < known ? nums[i] : 0)).join('.')
const high = ({ nums, known }) => {
  if (known === 0) return null
  if (known === 3) return null
  const out = nums.slice(0, known)
  out[known - 1] += 1
  return [...out, ...Array(3 - known).fill(0)].join('.')
}

function comparator(token) {
  const m = /^(<=|>=|<|>|=|\^|~)?\s*(.*)$/.exec(token)
  const [op = '', rest] = [m[1], m[2]]
  const p = partialOf(rest)
  if (p === null) return null
  const lo = low(p)
  const hi = high(p)
  const ge = (x) => (v) => compare(v, x) >= 0
  const lt = (x) => (v) => compare(v, x) < 0
  const all = () => true
  if (op === '^') {
    const [a, b, c] = [p.nums[0] ?? 0, p.nums[1] ?? 0, p.nums[2] ?? 0]
    let upper
    if (a > 0 || p.known === 1) upper = `${a + 1}.0.0`
    else if (b > 0 || p.known === 2) upper = `0.${b + 1}.0`
    else upper = `0.0.${c + 1}`
    return p.known === 0 ? [all] : [ge(lo), lt(upper)]
  }
  if (op === '~') {
    if (p.known === 0) return [all]
    const upper = p.known === 1 ? `${p.nums[0] + 1}.0.0` : `${p.nums[0]}.${p.nums[1] + 1}.0`
    return [ge(lo), lt(upper)]
  }
  if (op === '' || op === '=') return p.known === 0 ? [all] : p.known === 3 ? [(v) => compare(v, lo) === 0] : [ge(lo), lt(hi)]
  if (op === '>=') return [ge(lo)]
  if (op === '<') return p.known === 0 ? [() => false] : [lt(lo)]
  if (op === '>') return p.known === 0 ? [() => false] : p.known === 3 ? [(v) => compare(v, lo) > 0] : [ge(hi)]
  if (op === '<=') return p.known === 0 ? [all] : p.known === 3 ? [(v) => compare(v, lo) <= 0] : [lt(hi)]
  return null
}

export function satisfies(version, range) {
  if (parse(version) === null || typeof range !== 'string') return false
  return range.split('||').some((set) => {
    const text = set.trim()
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text)
    let tests
    if (hyphen) {
      const a = partialOf(hyphen[1])
      const b = partialOf(hyphen[2])
      if (a === null || b === null) return false
      tests = [(v) => compare(v, low(a)) >= 0, b.known === 3 ? (v) => compare(v, low(b)) <= 0 : b.known === 0 ? () => true : (v) => compare(v, high(b)) < 0]
    } else {
      const parts = text === '' ? ['*'] : text.replace(/(<=|>=|<|>|=|\^|~)\s+/g, '$1').split(/\s+/)
      tests = []
      for (const part of parts) {
        const got = comparator(part)
        if (got === null) return false
        tests.push(...got)
      }
    }
    return tests.every((t) => t(version))
  })
}
