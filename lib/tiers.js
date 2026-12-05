// Application tiers:
//   read  — browsers: visible in screenshots, no input (use the DSH browser tools instead)
//   click — terminals and IDEs: plain left clicks and scrolling only (use the bash tool for commands)
//   full  — everything else
// Some applications can never be granted: DSH itself and system credential stores.
import { t } from './i18n.js'

export const TIER_ORDER = { read: 0, click: 1, full: 2 }

const BROWSERS = [
  'com.apple.Safari', 'com.apple.SafariTechnologyPreview', 'com.google.Chrome', 'com.google.Chrome.beta',
  'com.google.Chrome.dev', 'com.google.Chrome.canary', 'org.chromium.Chromium', 'org.mozilla.firefox',
  'org.mozilla.firefoxdeveloperedition', 'org.mozilla.nightly', 'com.microsoft.edgemac', 'com.microsoft.edgemac.Beta',
  'company.thebrowser.Browser', 'company.thebrowser.dia', 'com.brave.Browser', 'com.operasoftware.Opera',
  'com.operasoftware.OperaGX', 'com.vivaldi.Vivaldi', 'com.kagi.kagimacOS', 'app.zen-browser.zen',
  'org.torproject.torbrowser', 'com.duckduckgo.macos.browser', 'ai.perplexity.comet', 'com.openai.atlas',
]

/** A web browser (by bundle id): its pages can be read with browser_read and, with browser control, operated. */
export function isBrowser(app) { return BROWSERS.includes(app?.bundleId ?? '') }

const TERMINALS_AND_IDES = [
  'com.apple.Terminal', 'com.googlecode.iterm2', 'com.mitchellh.ghostty', 'dev.warp.Warp-Stable', 'dev.warp.Warp',
  'net.kovidgoyal.kitty', 'io.alacritty', 'org.alacritty', 'co.zeit.hyper', 'com.github.wez.wezterm', 'org.tabby',
  'com.microsoft.VSCode', 'com.microsoft.VSCodeInsiders', 'com.vscodium', 'com.todesktop.230313mzl4w4u92',
  'com.exafunction.windsurf', 'dev.zed.Zed', 'dev.zed.Zed-Preview', 'com.sublimetext.4', 'com.sublimetext.3',
  'com.apple.dt.Xcode', 'com.panic.Nova', 'com.barebones.bbedit', 'com.google.android.studio', 'com.trae.app',
  'com.qoder.ide', 'com.kiro.app',
]
const TERMINAL_PREFIXES = ['com.jetbrains.']

const DENIED = {
  'com.deepseek.dsh': 'DeepSeek Harness cannot control itself',
  'com.apple.keychainaccess': 'Keychain Access holds credentials',
  'com.apple.Passwords': 'Passwords holds credentials',
  'com.1password.1password': 'password managers hold credentials',
  'com.agilebits.onepassword7': 'password managers hold credentials',
  'com.bitwarden.desktop': 'password managers hold credentials',
}

/**
 * @param {{ bundleId?: string, name?: string }} app
 * @param {Record<string, 'read'|'click'|'full'|'deny'>} [overrides] user configuration, keyed by bundle id
 * @returns {{ tier: 'read'|'click'|'full' } | { denied: string }}
 */
export function classify(app, overrides = {}) {
  const id = app.bundleId ?? ''
  const override = overrides[id]
  if (override === 'deny') return { denied: 'blocked by the plugin configuration' }
  if (override) return { tier: override }
  if (DENIED[id]) return { denied: DENIED[id] }
  // The plugin's own helper draws the live-view panel and its Allow / Done / Stop buttons.
  if (/(^|\/)cu-helper$/.test(String(app.path ?? '')) || app.name === 'cu-helper') return { denied: 'the computer-use helper (its panel answers for the user) cannot be controlled' }
  if (BROWSERS.includes(id)) return { tier: 'read' }
  if (TERMINALS_AND_IDES.includes(id) || TERMINAL_PREFIXES.some(p => id.startsWith(p))) return { tier: 'click' }
  return { tier: 'full' }
}

/**
 * Sensitive apps: mail, chat, system settings and money. Acting in them needs the user to be watching
 * ("watch mode"); reading them does not.
 */
const SENSITIVE_APPS = {
  mail: { ids: ['com.apple.mail', 'com.microsoft.Outlook', 'com.readdle.smartemail-Mac', 'it.bloop.airmail2', 'com.google.Gmail', 'com.mimestream.Mimestream', 'com.tencent.foxmail', 'com.netease.mail'] },
  chat: { ids: ['com.apple.MobileSMS', 'com.tencent.xinWeChat', 'com.tencent.qq', 'com.tinyspeck.slackmacgap', 'com.hnc.Discord', 'ru.keepcoder.Telegram', 'org.telegram.desktop', 'net.whatsapp.WhatsApp', 'desktop.WhatsApp', 'com.microsoft.teams2', 'com.facebook.archon', 'com.electron.lark', 'com.bytedance.lark', 'com.alibaba.DingTalkMac', 'com.tencent.WeWorkMac', 'org.whispersystems.signal-desktop'] },
  settings: { ids: ['com.apple.systempreferences', 'com.apple.Settings', 'com.apple.ScreenTimeSettings'] },
  money: { ids: ['com.quicken.Quicken', 'com.youneedabudget.evergreen', 'com.moneymoney-app.retail', 'com.apple.stocks', 'com.coinbase.Coinbase', 'com.binance.BinanceDesktop', 'com.robinhood.desktop'] },
}

/** @returns {{ kind: string, en: string } | undefined} the kind (its name for the user is apps.kinds.<kind>) */
export function sensitiveApp(app, extra = []) {
  const id = app?.bundleId ?? ''
  if (extra.includes(id)) return { kind: 'custom', en: t('en', 'apps.kinds.custom') }
  for (const [kind, c] of Object.entries(SENSITIVE_APPS)) if (c.ids.includes(id)) return { kind, en: t('en', `apps.kinds.${kind}`) }
  return undefined
}

const MOD_ALIASES = { command: 'cmd', super: 'cmd', meta: 'cmd', win: 'cmd', control: 'ctrl', option: 'alt', opt: 'alt' }
/** Shortcuts that act on the whole system rather than the app: quit, switch, lock, log out, force quit… */
const SYSTEM_COMBOS = new Map([
  ['cmd+q', 'quit the app'], ['cmd+tab', 'switch apps'], ['cmd+shift+tab', 'switch apps'], ['cmd+`', 'switch windows'],
  ['alt+cmd+escape', 'force quit'], ['alt+cmd+shift+escape', 'force quit'], ['cmd+ctrl+q', 'lock the screen'],
  ['cmd+shift+q', 'log out'], ['alt+cmd+shift+q', 'log out'], ['cmd+space', 'open Spotlight'], ['alt+cmd+space', 'open a Finder search'],
  ['ctrl+up', 'open Mission Control'], ['ctrl+down', 'show app windows'], ['ctrl+left', 'switch Spaces'], ['ctrl+right', 'switch Spaces'],
  ['alt+cmd+h', 'hide other apps'], ['alt+cmd+d', 'toggle the Dock'], ['cmd+ctrl+f', 'toggle full screen'], ['cmd+ctrl+space', 'open the emoji picker'],
])

/** Normalize "Cmd+Shift+Q" → "cmd+shift+q" with modifiers in a stable order. */
export function normalizeCombo(combo) {
  const parts = String(combo).toLowerCase().split('+').filter(Boolean).map(p => MOD_ALIASES[p] ?? p)
  const key = parts.pop() ?? ''
  const order = ['alt', 'cmd', 'ctrl', 'fn', 'shift']
  const mods = [...new Set(parts)].sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return [...mods, key === 'esc' ? 'escape' : key].join('+')
}

/** The first system-level shortcut in a key string, if any: { combo, what }. */
export function systemCombo(keys) {
  for (const c of String(keys ?? '').split(' ').filter(Boolean)) {
    const n = normalizeCombo(c)
    if (SYSTEM_COMBOS.has(n)) return { combo: c, what: SYSTEM_COMBOS.get(n) }
  }
  return undefined
}

/**
 * The tier an operation needs.
 * @param {'observe'|'click'|'input'} kind
 */
export function allowed(tier, kind) {
  const need = kind === 'observe' ? 'read' : kind === 'click' ? 'click' : 'full'
  return TIER_ORDER[tier] >= TIER_ORDER[need]
}

export function tierError(app, tier, what) {
  const hint = tier === 'read'
    ? 'This app is view-only (a browser). Read the page with browser_read. To click and type on a website, call request_access with the browser, browser_control: true and the sites you need; public pages can also be fetched with a web fetch tool if you have one.'
    : 'This app allows only plain left clicks and scrolling (a terminal or IDE). Use the bash tool for commands; do not work around this.'
  return `${what} is not allowed in ${app.name} (tier "${tier}"). ${hint}`
}
