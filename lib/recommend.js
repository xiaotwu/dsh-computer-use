// The recommended answer on a consent card, judged from the conversation: what the user asked for in their own
// words, the plan they approved, and whether suspicious text was read. It only marks a button; the user decides.
// "Always" is never recommended.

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

/**
 * Words that say the user wants this kind of high-impact action (lowercase). Latin words match whole words only,
 * so "remove" is not "move" and "notebook" is not "book"; nouns that only name a thing ("email", "settings")
 * are left out because reading an inbox is not asking to send.
 */
const KIND_WORDS = {
  send: ['send', 'reply', 'forward', 'email it', 'email them', 'text them', '发送', '发给', '发一', '回复', '转发', '发消息', '发邮件'],
  delete: ['delete', 'remove', 'trash', 'clear', 'clean up', 'erase', '删除', '删掉', '清空', '移除', '清理'],
  pay: ['pay', 'buy', 'purchase', 'place an order', 'place the order', 'checkout', 'check out', '付款', '支付', '购买', '买', '下单'],
  submit: ['submit', 'apply', 'register', 'sign up', 'book', 'tick', 'check the box', '提交', '报名', '注册', '预订', '勾选'],
  publish: ['publish', 'post', 'tweet', 'share', '发布', '发帖', '分享'],
  account: ['password', 'sign out', 'log out', 'unsubscribe', 'deactivate', '密码', '退出登录', '注销', '取消订阅'],
  download: ['download', 'save', '下载', '保存'],
  install: ['install', 'uninstall', 'grant', 'authorize', 'permission', '安装', '卸载', '授权', '权限'],
  flow: ['copy', 'paste', 'move', 'transfer', 'fill', 'fill in', 'enter', 'put', '复制', '粘贴', '搬', '填', '录入', '转到', '放到'],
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
  return (ALIASES[lower(app?.bundleId)] ?? []).some(alias => hasTerm(t, alias))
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

/** The user's own words ask for this kind of action. */
export function asksFor(text, kind) {
  const t = lower(text)
  return Boolean(t) && (KIND_WORDS[kind] ?? []).some(w => hasTerm(t, w))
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

/** The recommendation for a high-impact action. */
export function recommendImpact({ userText, kind, label, inPlan, tainted }) {
  if (tainted) return { pick: 'deny', why: 'injection' }
  const asked = kind === 'sensitive' ? mentionsSite(userText, label)
    : String(kind).startsWith('flow:') ? asksFor(userText, 'flow')
      : asksFor(userText, kind)
  if (asked) return { pick: 'once', why: 'asked' }
  if (inPlan) return { pick: 'once', why: 'plan' }
  return { pick: 'deny', why: 'notAsked' }
}
