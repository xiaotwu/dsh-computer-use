// High-impact actions: sending, deleting, submitting, paying, publishing, changing an account. Before the
// plugin presses such a control, chooses such a menu item or sends such a shortcut, the user confirms.
// Research on computer-use agents shows prompt-level defences leave about half of injections working;
// a confirmation outside the model is the hard stop.
import { t } from './i18n.js'

/** Each category and the control labels that mean it (matched as whole words / phrases). Names are in the locale files. */
const CATEGORIES = [
  { kind: 'send', words: ['send', 'send now', 'send message', 'send email', '发送', '立即发送'] },
  { kind: 'publish', words: ['post', 'publish', 'tweet', 'share', 'upload', '发布', '发表', '分享', '上传'] },
  { kind: 'submit', words: ['submit', 'submit order', 'sign up', 'register', 'create account', '提交', '提交订单', '注册', '创建账户'] },
  { kind: 'delete', words: ['delete', 'delete permanently', 'remove', 'move to trash', 'move to bin', 'empty trash', 'erase', 'discard', 'clear history', '删除', '永久删除', '移除', '移到废纸篓', '清空废纸篓', '抹掉', '丢弃', '清除历史记录'] },
  { kind: 'pay', words: ['pay', 'pay now', 'buy', 'buy now', 'purchase', 'place order', 'order now', 'checkout', 'check out', 'confirm purchase', 'subscribe', 'donate', 'transfer', 'send money', 'withdraw', '付款', '支付', '立即支付', '确认支付', '购买', '立即购买', '下单', '结算', '去结算', '订阅', '捐赠', '转账', '提现'] },
  { kind: 'account', words: ['change password', 'reset password', 'delete account', 'close account', 'deactivate', 'sign out', 'log out', 'unsubscribe', '修改密码', '重置密码', '删除账户', '注销', '注销账户', '停用', '退出登录', '取消订阅'] },
  { kind: 'download', words: ['download', 'download now', 'download file', '下载', '立即下载'] },
  { kind: 'install', words: ['install', 'uninstall', 'allow', 'authorize', 'grant access', 'accept', 'agree', 'i agree', '安装', '卸载', '授权', '允许', '同意', '我同意', '接受'] },
]

/** Labels that start like a high-impact word but only format text (the Chinese for "strikethrough" starts with "delete"). */
const NOT_IMPACT = ['删除线', '移除格式', '清除格式', 'remove formatting', 'remove format', 'remove style', 'remove link', 'remove highlight']

const norm = (s) => String(s ?? '').toLowerCase().replace(/[…\.]+$/u, '').replace(/\s+/g, ' ').trim()
const CJK = /[㐀-鿿]/u

/** Does a control label mean a high-impact action? Matches the whole label or its leading words ("Send Message", "Delete 3 Items"). */
export function classifyLabel(label) {
  const l = norm(label)
  if (!l || l.length > 60) return undefined
  if (NOT_IMPACT.some(w => l === w || l.startsWith(`${w} `) || (CJK.test(w) && l.startsWith(w)))) return undefined
  for (const c of CATEGORIES) {
    for (const w of c.words) {
      if (l === w) return { kind: c.kind, label: String(label).trim() }
      if (CJK.test(w) ? l.startsWith(w) && l.length <= w.length + 6 : new RegExp(`^${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(l)) {
        return { kind: c.kind, label: String(label).trim() }
      }
    }
  }
  return undefined
}

/** The label of an accessibility element as the user sees it. */
export function elementLabel(info) {
  return info?.title || info?.description || info?.value || ''
}

/** High-impact control? Only buttons, menu items, links and similar — not text fields that happen to contain "send". */
export function classifyElement(info) {
  if (!info) return undefined
  const role = String(info.role ?? '')
  if (!['AXButton', 'AXMenuItem', 'AXMenuButton', 'AXLink', 'AXPopUpButton', 'AXCheckBox', 'AXRadioButton', 'AXCell', 'AXImage', 'AXStaticText', 'AXGroup'].includes(role)) return undefined
  return classifyLabel(elementLabel(info))
}

/** Menu path: the item chosen is the last element. */
export function classifyMenuPath(path) {
  if (!Array.isArray(path) || path.length < 2) return undefined
  return classifyLabel(path[path.length - 1])
}

/** Messaging apps, where Return in the compose field sends. */
export const MESSAGING_APPS = new Set([
  'com.apple.MobileSMS', 'com.tencent.xinWeChat', 'com.tencent.qq', 'com.tinyspeck.slackmacgap', 'com.hnc.Discord',
  'ru.keepcoder.Telegram', 'org.telegram.desktop', 'net.whatsapp.WhatsApp', 'desktop.WhatsApp', 'com.microsoft.teams2',
  'com.facebook.archon', 'com.electron.lark', 'com.bytedance.lark', 'com.alibaba.DingTalkMac', 'com.tencent.WeWorkMac',
])

const KEY_ALIASES = { command: 'cmd', super: 'cmd', meta: 'cmd', control: 'ctrl', option: 'alt', opt: 'alt', enter: 'return', backspace: 'delete' }
function normCombo(c) {
  const parts = String(c).toLowerCase().split('+').filter(Boolean).map(p => KEY_ALIASES[p] ?? p)
  const key = parts.pop() ?? ''
  return [...new Set(parts)].sort().concat(KEY_ALIASES[key] ?? key).join('+')
}

/** Keyboard shortcuts that send or delete. */
const KEY_IMPACT = new Map([
  ['cmd+return', { kind: 'send', label: '⌘↩' }], ['cmd+shift+d', { kind: 'send', label: '⇧⌘D' }],
  ['cmd+delete', { kind: 'delete', label: '⌘⌫' }], ['cmd+shift+delete', { kind: 'delete', label: '⇧⌘⌫' }],
  ['alt+cmd+shift+delete', { kind: 'delete', label: '⌥⇧⌘⌫' }], ['alt+cmd+delete', { kind: 'delete', label: '⌥⌘⌫' }],
])

/** @param {string} keys space-separated combos @param {string} [bundleId] */
export function classifyKeys(keys, bundleId) {
  for (const c of String(keys ?? '').split(' ').filter(Boolean)) {
    const n = normCombo(c)
    if (KEY_IMPACT.has(n)) return KEY_IMPACT.get(n)
    if (n === 'return' && MESSAGING_APPS.has(bundleId)) return { kind: 'send', label: '↩' }
  }
  return undefined
}

/** Typing a line break in a messaging app sends the message. */
export function classifyTyping(text, bundleId) {
  return MESSAGING_APPS.has(bundleId) && /[\r\n]/.test(String(text ?? '')) ? { kind: 'send', label: '↩' } : undefined
}

/** What a kind of action is called, in a locale (English for messages to the model). */
export function kindName(kind, locale = 'en') {
  const name = t(locale, `impact.kinds.${kind}`)
  return name.startsWith('impact.') ? kind : name
}

/**
 * The kinds of high-impact action a plan mentions anywhere in its steps ("Send the summary to Ana" → send).
 * @param {string[]|string} steps
 * @returns {Set<string>}
 */
export function classifyPlan(steps) {
  const text = norm([steps].flat().join('\n'))
  const kinds = new Set()
  for (const c of CATEGORIES) {
    for (const w of c.words) {
      // Whole words with their usual endings: "sends", "deleting" count; "sender" does not.
      const stem = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/e$/, '')
      const hit = CJK.test(w) ? text.includes(w) : new RegExp(`\\b${stem}(e|es|ed|ing|s)?\\b`).test(text)
      if (hit) { kinds.add(c.kind); break }
    }
  }
  return kinds
}
