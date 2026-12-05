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

/** Words that say the user wants this kind of high-impact action (lowercase). */
const KIND_WORDS = {
  send: ['send', 'email', 'reply', 'forward', 'message', 'text ', '发送', '发给', '发一', '回复', '转发', '发消息', '发邮件'],
  delete: ['delete', 'remove', 'trash', 'clear', 'clean up', '删除', '删掉', '清空', '移除', '清理'],
  pay: ['pay', 'buy', 'purchase', 'order', 'checkout', '付款', '支付', '购买', '买', '下单'],
  submit: ['submit', 'apply', 'register', 'sign up', 'book', 'tick', 'check the', '提交', '报名', '注册', '预订', '勾选'],
  publish: ['publish', 'post', 'tweet', 'share', '发布', '发帖', '分享'],
  account: ['account', 'password', 'profile', 'setting', '账户', '账号', '密码', '设置'],
  download: ['download', 'save', '下载', '保存'],
  install: ['install', 'grant', 'allow', 'permission', '安装', '授权', '权限'],
  flow: ['copy', 'paste', 'move', 'transfer', 'fill', 'enter', 'put ', '复制', '粘贴', '搬', '填', '录入', '转到', '放到'],
}

const lower = (s) => String(s ?? '').toLowerCase()

/** The user's own words name this app (its name, a significant word of it, or a common alias). */
export function mentionsApp(text, app) {
  const t = lower(text)
  if (!t) return false
  const name = lower(app?.name)
  if (name && t.includes(name)) return true
  for (const word of name.split(/[^\p{L}\p{N}]+/u)) if (word.length >= 4 && t.includes(word)) return true
  for (const alias of ALIASES[lower(app?.bundleId)] ?? []) if (t.includes(alias)) return true
  return false
}

/** The user's own words name this site (its host or its main label, e.g. "github" for github.com). */
export function mentionsSite(text, site) {
  const t = lower(text)
  const s = lower(site)
  if (!t || !s) return false
  if (t.includes(s)) return true
  const label = s.split('.').filter(x => x.length >= 3).sort((a, b) => b.length - a.length)[0]
  return Boolean(label && t.includes(label))
}

/** The user's own words ask for this kind of action. */
export function asksFor(text, kind) {
  const t = lower(text)
  return Boolean(t) && (KIND_WORDS[kind] ?? []).some(w => t.includes(w))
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
