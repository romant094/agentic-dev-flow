// KEV and EPSS: the two public feeds that say how likely a CVE is to be exploited.
// Each call returns { ok, value }; a failure is retried once, then ok is false.
export const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json'
export const EPSS_URL = 'https://api.first.org/data/v1/epss?cve='
const CHUNK = 100

const defaultFetcher = (url) => fetch(url, { signal: AbortSignal.timeout(30000) })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function getJson(url, fetcher, delayMs) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetcher(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return { ok: true, value: await response.json() }
    } catch {
      if (attempt === 0) await sleep(delayMs)
    }
  }
  return { ok: false, value: null }
}

export async function kevSet(fetcher = defaultFetcher, { delayMs = 2000 } = {}) {
  const got = await getJson(KEV_URL, fetcher, delayMs)
  if (!got.ok) return { ok: false, value: new Set() }
  return { ok: true, value: new Set((got.value.vulnerabilities ?? []).map((v) => v.cveID)) }
}

export async function epssMap(cves, fetcher = defaultFetcher, { delayMs = 2000 } = {}) {
  const map = new Map()
  for (let i = 0; i < cves.length; i += CHUNK) {
    const got = await getJson(`${EPSS_URL}${cves.slice(i, i + CHUNK).join(',')}`, fetcher, delayMs)
    if (!got.ok) return { ok: false, value: new Map() }
    for (const row of got.value.data ?? []) map.set(row.cve, Number(row.epss))
  }
  return { ok: true, value: map }
}
