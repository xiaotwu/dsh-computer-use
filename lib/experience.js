// Learning from history: what earlier conversations did in an app, condensed into a short note the model gets
// the first time it works in that app in a conversation. Built only from the action history (which never holds
// typed text), and only when the user lets the history be used.

/** What to do instead, for the guards that stop actions most often (model-facing, English). */
const ADVICE = {
  LINK_BLOCKED: 'open addresses with browser_navigate instead of clicking links in this app',
  TIER_BLOCKED: 'this app only allows some kinds of input; use the tools its tier allows',
  SITE_NOT_ALLOWED: 'ask for the site with request_access before acting on it',
  ELEMENT_OTHER_APP: 'take a fresh app_screenshot of this app before clicking',
  WINDOW_OTHER_APP: 'take a fresh app_screenshot of this app before clicking',
  NO_WINDOW: 'open a window first (browser_navigate, or the app\'s File menu)',
  NOT_FOUND: 'take a fresh screenshot; element ids change when the window changes',
  AX_ACTION_FAILED: 'click by coordinate, or use app_menu for the same command',
  LOOP_DETECTED: 'change approach instead of repeating the same action',
  SYSTEM_KEYS_BLOCKED: 'use app_menu for the command instead of a system shortcut',
  PASSWORD_FIELD: 'hand password entry to the user with hand_over_to_user',
}

/**
 * An address as a reusable pattern: scheme dropped, "www." dropped, query values and the fragment replaced by "…",
 * so a search that worked ("…/w/index.php?search=…") can be reused for another search.
 */
export function addressPattern(raw) {
  let u
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`) } catch { return undefined }
  if (!/^https?:$/.test(u.protocol)) return undefined
  const host = u.hostname.replace(/^www\./, '')
  const path = u.pathname === '/' ? '' : decodeURI(u.pathname).replace(/\/$/, '')
  const query = [...u.searchParams.keys()].map(k => `${k}=…`).join('&')
  return `${host}${path}${query ? `?${query}` : ''}${u.hash ? '#…' : ''}`
}

const top = (counts, n) => [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1)

/**
 * A short note on earlier work in this app, or undefined when there is too little to go on.
 * @param {object[]} entries action history, newest first
 * @param {{ name?: string, bundleId?: string }} app
 */
export function experienceFor(entries, app, { min = 5 } = {}) {
  const names = new Set([app?.name, app?.bundleId].filter(Boolean).map(s => String(s).toLowerCase()))
  const mine = entries.filter(e => e?.app && names.has(String(e.app).toLowerCase()) && e.session !== 'settings')
  if (mine.length < min) return undefined
  const menus = new Map(); const keys = new Map(); const sites = new Map(); const failures = new Map()
  let ok = 0
  for (const e of mine) {
    if (e.ok) ok++
    const a = e.args ?? {}
    if (e.ok && e.tool === 'app_menu' && Array.isArray(a.path) && a.path.length) bump(menus, a.path.join(' → '))
    if (e.ok && e.tool === 'app_key' && typeof a.keys === 'string') bump(keys, a.keys)
    if (e.ok && e.tool === 'browser_navigate' && typeof a.url === 'string') {
      const pattern = addressPattern(a.url)
      if (pattern) bump(sites, pattern)
    }
    if (!e.ok && e.code && e.code !== 'ACTION_DECLINED') bump(failures, e.code)
  }
  const lines = []
  const menuTop = top(menus, 4)
  if (menuTop.length) lines.push(`Menu commands that worked: ${menuTop.map(([p]) => p).join('; ')}.`)
  const keyTop = top(keys, 4)
  if (keyTop.length) lines.push(`Keys that worked: ${keyTop.map(([k]) => k).join(', ')}.`)
  const siteTop = top(sites, 6)
  if (siteTop.length) lines.push(`Addresses that worked (… marks what to fill in; open them directly with browser_navigate): ${siteTop.map(([s]) => s).join(' ; ')}.`)
  for (const [code, n] of top(failures, 3)) {
    if (n < 2) continue
    lines.push(`Stopped ${n} times by ${code}${ADVICE[code] ? `: ${ADVICE[code]}` : ''}.`)
  }
  if (!lines.length) return undefined
  const rate = Math.round((ok / mine.length) * 100)
  return `From earlier work in ${app.name} (${mine.length} actions, ${rate}% succeeded):\n- ${lines.join('\n- ')}`
}
