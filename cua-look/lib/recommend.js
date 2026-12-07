// The recommended answer on an approval card, judged from what the user asked for in their own words. It only
// marks a button; the user decides. "Always" is never recommended.

/** Other names users write for common apps (lowercase). The app's own name always counts. */
const ALIASES = {
  'com.apple.notes': ['备忘录', 'note', 'notes'],
  'com.apple.finder': ['访达', 'finder', '文件夹', 'folder', 'files', '文件'],
  'com.apple.mail': ['邮件', 'email', 'e-mail', 'mail', '邮箱'],
  'com.apple.mobilesms': ['信息', 'imessage', 'sms', 'messages', '短信'],
  'com.apple.ical': ['日历', 'calendar', 'event', '日程'],
  'com.apple.reminders': ['提醒事项', 'reminder', '提醒', 'todo', '待办'],
  'com.apple.textedit': ['文本编辑', 'textedit', 'text edit'],
  'com.apple.systempreferences': ['系统设置', 'system settings', 'settings', '设置'],
  'com.apple.safari': ['safari', '浏览器', 'browser'],
  'com.google.chrome': ['chrome', '谷歌浏览器', '浏览器', 'browser'],
  'com.microsoft.edgemac': ['edge', '浏览器', 'browser'],
  'org.mozilla.firefox': ['firefox', '火狐', '浏览器', 'browser'],
  'com.apple.calculator': ['计算器', 'calculator'],
  'com.apple.chess': ['国际象棋', '象棋', 'chess'],
  'com.apple.preview': ['预览', 'preview', 'pdf'],
  'com.apple.music': ['音乐', 'music'],
  'com.apple.photos': ['照片', 'photos', 'photo'],
  'com.apple.maps': ['地图', 'maps', 'map'],
  'com.apple.iwork.pages': ['pages', '文稿'],
  'com.apple.iwork.numbers': ['numbers', '表格'],
  'com.apple.iwork.keynote': ['keynote', '幻灯片'],
  'com.tencent.xinwechat': ['微信', 'wechat'],
  'com.tencent.qq': ['qq'],
}

const lower = (s) => String(s ?? '').toLowerCase()
const LATIN = /^[\p{Script=Latin}\p{N}\s'-]+$/u
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Does the text contain this term? Latin terms as whole words ("ask" is not in "task"; Chinese next to them,
 * as when a Chinese sentence names an app in Latin letters, is a boundary), other scripts anywhere.
 */
export function hasTerm(text, term) {
  const t = lower(text)
  const w = lower(term).trim()
  if (!t || !w) return false
  if (!LATIN.test(w)) return t.includes(w)
  return new RegExp(`(?<![\\p{Script=Latin}\\p{N}])${escape(w).replace(/ +/g, '\\s+')}(?![\\p{Script=Latin}\\p{N}])`, 'u').test(t)
}

/** Second-level labels that are not a site's own name ("co" in example.co.uk). */
const GENERIC_LABELS = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'mil'])

/** The label that names a site: "example" for mail.example.com and example.co.uk. */
export function siteName(site) {
  const labels = lower(site).replace(/^\*\./, '').split('.').filter(Boolean)
  if (labels.length < 2) return labels[0]
  const i = labels.length >= 3 && GENERIC_LABELS.has(labels[labels.length - 2]) ? labels.length - 3 : labels.length - 2
  return labels[i]
}

/** The user's own words name this app (its name, a significant word of it, or a common alias). */
export function mentionsApp(text, app) {
  const t = lower(text)
  if (!t) return false
  const name = lower(app?.name)
  if (name && hasTerm(t, name)) return true
  for (const word of name.split(/[^\p{L}\p{N}]+/u)) if (word.length >= 4 && hasTerm(t, word)) return true
  // Without a bundle id (approval questions carry only the name), find the aliases by the app's name.
  const aliases = ALIASES[lower(app?.bundleId)]
    ?? Object.entries(ALIASES).find(([id]) => id.split('.').pop() === name.replace(/\s+/g, ''))?.[1] ?? []
  return aliases.some(alias => hasTerm(t, alias))
}

/** The user's own words name this site (its host, or the label that names it: "example" for mail.example.com). */
export function mentionsSite(text, site) {
  const t = lower(text)
  const s = lower(site)
  if (!t || !s) return false
  if (t.includes(s)) return true
  const name = siteName(s)
  return Boolean(name && name.length >= 3 && hasTerm(t, name))
}

/**
 * The recommendation for an access request.
 * @returns {{ pick: 'allow'|'deny', why: string, vars?: object }} `why` is a key under cards.recommend
 */
export function recommendAccess({ userText, apps, sites = [], sensitive = () => undefined, tainted }) {
  if (tainted) return { pick: 'deny', why: 'injection' }
  const unnamed = apps.filter(a => !mentionsApp(userText, a))
  if (unnamed.length) return { pick: 'deny', why: 'notMentioned', vars: { apps: unnamed.map(a => a.name) } }
  const risky = sites.find(s => sensitive(s) && !mentionsSite(userText, s))
  if (risky) return { pick: 'deny', why: 'sensitiveSite', vars: { site: risky } }
  return { pick: 'allow', why: apps.length ? 'mentioned' : 'asked', vars: { apps: apps.map(a => a.name) } }
}
