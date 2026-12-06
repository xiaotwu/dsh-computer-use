// Site scope for browsers under full control: the user approves a list of sites; actions happen only there.
// Sensitive sites (banking, payments, trading, government ID, webmail) need confirmation for every action.
import { t } from './i18n.js'

/** "https://www.Example.com:8080/x" or "*.example.com" → "example.com"-style host, lowercased. */
export function normalizeSite(site) {
  let s = String(site ?? '').trim().toLowerCase()
  if (!s) return ''
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^\*\./, '')
  s = s.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '')
  return /^[a-z0-9.-]+$/.test(s) && s.includes('.') || s === 'localhost' ? s : ''
}

export function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' }
}

/**
 * Domains under which anyone can publish a site (shared hosting), and country second-level domains. Approving
 * one would approve every site under it, a stranger's included, so the exact host must be named instead.
 */
const SHARED_SUFFIXES = new Set([
  'github.io', 'gitlab.io', 'bitbucket.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'herokuapp.com',
  'appspot.com', 'web.app', 'firebaseapp.com', 'azurewebsites.net', 'cloudfront.net', 's3.amazonaws.com',
  'amazonaws.com', 'blogspot.com', 'wordpress.com', 'tumblr.com', 'glitch.me', 'repl.co', 'replit.app', 'onrender.com',
  'fly.dev', 'ngrok.io', 'ngrok-free.app', 'ngrok.app', 'trycloudflare.com', 'surge.sh', 'neocities.org', 'notion.site',
  'webflow.io', 'framer.app', 'wixsite.com', 'carrd.co', 'streamlit.app', 'hf.space', 'deno.dev', 'railway.app',
  'translate.goog', 'googleusercontent.com', 'blob.core.windows.net', 'r2.dev', 'vercel.sh', 'gitee.io',
])
const COUNTRY_SECOND_LEVEL = /^(com|net|org|gov|edu|co|ac|or|ne|go|gob|mil|ltd|plc|nom|biz|info)\.[a-z]{2}$/

/** A site entry so broad that approving it approves sites anyone can publish. */
export function siteTooBroad(site) {
  const s = normalizeSite(site)
  if (!s || s === 'localhost') return false
  if (!s.includes('.')) return true
  return SHARED_SUFFIXES.has(s) || COUNTRY_SECOND_LEVEL.test(s)
}

/** A host is allowed if it is an approved site or one of its subdomains. */
export function siteAllowed(host, sites) {
  const h = String(host ?? '').toLowerCase().replace(/^www\./, '')
  if (!h) return false
  for (const site of sites ?? []) if (h === site || h.endsWith(`.${site}`)) return true
  return false
}

/** Pages that are not on the web: start pages, blank tabs, local previews. */
export function isLocalPage(url) {
  const u = String(url ?? '')
  return !u || /^(about|favorites|topsites|chrome|edge|brave|safari-resource|file|data):/i.test(u) || u === 'Start Page'
}

/** Typed text in an address bar: a URL (with its host and query) or a search. */
export function parseTyped(text) {
  const t = String(text ?? '').replace(/[\r\n]+$/, '').trim()
  if (!t || /\s/.test(t)) return { kind: 'search', text: t }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`
  try {
    const u = new URL(withScheme)
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return { kind: 'search', text: t }
    return { kind: 'url', host: u.hostname.toLowerCase().replace(/^www\./, ''), queryLength: (u.search + u.hash).length, url: u.toString() }
  } catch {
    return { kind: 'search', text: t }
  }
}

/** The focused control is a browser's address bar. */
export function isAddressBar(focus) {
  const label = [focus?.description, focus?.title, focus?.identifier].filter(Boolean).join(' ').toLowerCase()
  return /address|smart search|location|url|地址|搜索或输入/.test(label) && /AXTextField|AXComboBox|AXSearchField/.test(String(focus?.role ?? ''))
}

/** URL query strings longer than this when typed are treated as data leaving through the URL. */
export const LONG_QUERY = 120

const SENSITIVE = [
  { kind: 'bank', re: /(^|\.)(bank|banking|chase|wellsfargo|bankofamerica|citi|citibank|hsbc|barclays|santander|capitalone|usbank|pnc|tdbank|ally|schwab|icbc|ccb|boc|abchina|cmbchina|bankcomm|psbc|spdb|cib|cmbc|pingan|hdfcbank|sbi|dbs|ocbc|uob)\./ },
  { kind: 'pay', re: /(^|\.)(paypal|venmo|cash\.app|stripe|wise|revolut|alipay|tenpay|pay\.weixin|zelle|klarna|afterpay|payoneer|skrill)\b/ },
  { kind: 'trade', re: /(^|\.)(robinhood|fidelity|vanguard|etrade|interactivebrokers|ibkr|webull|futu|futunn|tigerbrokers|coinbase|binance|kraken|okx|bybit|bitget|kucoin|bitfinex|huobi|htx|metamask)\.|^(exchange\.)?gemini\.com$|(^|\.)crypto\.com$/ },
  { kind: 'gov', re: /(^|\.)(gov|gov\.cn|gov\.uk|gc\.ca|gov\.au|irs\.gov|ssa\.gov|login\.gov|id\.me|12306\.cn|chsi\.com\.cn)$|\.gov\.|\.gov$/ },
  { kind: 'mail', re: /^(mail\.google\.com|outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com|mail\.yahoo\.com|mail\.qq\.com|exmail\.qq\.com|mail\.163\.com|mail\.126\.com|mail\.aliyun\.com|mail\.proton\.me|app\.fastmail\.com|icloud\.com)$/ },
]

/** @returns {{ kind: string, en: string } | undefined} the kind (its name for the user is sites.kinds.<kind>) */
export function sensitiveSite(host) {
  const h = String(host ?? '').toLowerCase().replace(/^www\./, '')
  if (!h) return undefined
  for (const c of SENSITIVE) if (c.re.test(h)) return { kind: c.kind, en: t('en', `sites.kinds.${c.kind}`) }
  return undefined
}
