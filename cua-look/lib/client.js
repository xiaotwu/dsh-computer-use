window.__ModuleLoader__.load({id:"dsh-cua-look",factory:require=>{var module={exports:{}};var exports=module.exports;
// Page part of dsh-cua-look: a floating approval card in front of the official Computer Use card, and a small
// settings section. The card shows the official question and answers it only with the official answers,
// through the same pending question the official card uses; it adds the app, a recommended answer, keyboard
// shortcuts and a close button. While the progress card is up, it offers the same answers; one picked there
// comes back here and is given to the question the same way. Written in the DSH client module format.
const React = require('react')
const ReactDOM = require('react-dom')
const { Button, Switch } = require('@deepseek-ai/dsh-client-ui-primitives')
const h = React.createElement
const { useEffect, useState, useCallback } = React

// ---- language: always DSH's own interface language ----
const uiLocale = () => (/^zh/i.test(document.documentElement.lang || navigator.language || '') ? 'zh-CN' : 'en')

const MESSAGES = {
  en: {
    nav: 'Computer Use Look',
    title: 'Computer Use Look',
    intro: 'Makes the official Computer Use easier to follow and answer. What Computer Use can do stays the same.',
    card: 'Progress card', cardDesc: 'While Computer Use works, show its steps in a corner of the screen.',
    fold: 'Fold DeepSeek Harness into the card', foldDesc: 'Only when you were looking at DeepSeek Harness as it started.',
    recommend: 'Recommended answer', recommendDesc: 'Mark the answer that fits what you asked for.',
    allow: 'Allow for this conversation', always: 'Always allow', deny: 'Deny',
    risks: 'What this allows', risksText: 'DeepSeek can open the app if needed, read it, take screenshots and act in it in the background. Some apps restrict automation. You can stop it at any time in DeepSeek Harness.',
    systemInput: 'Use your mouse and keyboard',
    answerAbove: 'Answer in the conversation above',
    shortcuts: { recommended: 'Computer Use: choose the recommended answer', option1: 'Computer Use: choose answer 1', option2: 'Computer Use: choose answer 2', option3: 'Computer Use: choose answer 3', close: 'Computer Use: close the card (deny)' },
  },
  'zh-CN': {
    nav: '电脑操作外观',
    title: '电脑操作外观',
    intro: '让官方的电脑操作更容易看清、更容易回答。电脑操作能做的事不变。',
    card: '进度小窗', cardDesc: '电脑操作进行时，在屏幕角落显示它的每一步。',
    fold: '把 DeepSeek Harness 收进小窗', foldDesc: '只在开始时你正看着 DeepSeek Harness 的情况下。',
    recommend: '推荐答案', recommendDesc: '标出符合你要求的那个答案。',
    allow: '在这个对话中允许', always: '始终允许', deny: '拒绝',
    risks: '允许后会怎样', risksText: '需要时 DeepSeek 可以打开这个应用、读取内容、截图，并在后台操作它。部分应用会限制自动化操作。你随时可以在 DeepSeek Harness 中停止。',
    systemInput: '使用你的鼠标和键盘',
    answerAbove: '请在上方对话中回答',
    shortcuts: { recommended: '电脑操作：选择推荐的回答', option1: '电脑操作：选择第 1 个回答', option2: '电脑操作：选择第 2 个回答', option3: '电脑操作：选择第 3 个回答', close: '电脑操作：关闭确认卡片（拒绝）' },
  },
}
const t = () => MESSAGES[uiLocale()] ?? MESSAGES.en

const api = async (path, payload) => {
  const url = new URL(`api/cua-look/${path}`, document.baseURI).toString()
  const res = await fetch(url, payload === undefined
    ? { credentials: 'same-origin', cache: 'no-store' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  const body = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
  return body
}

/** A line in the plugin's diagnostic record (no conversation content), each key at most once per page. */
const diagSeen = new Set()
function diag(event, detail = '', key = `${event} ${detail}`) {
  if (diagSeen.has(key)) return
  diagSeen.add(key)
  void api('diag', { event, detail: String(detail) }).catch(() => {})
}

/** Tell the plugin which language DSH's interface is in: the progress card follows it. */
let reportedLocale = ''
async function reportAppLocale() {
  const lang = uiLocale()
  if (lang === reportedLocale) return
  reportedLocale = lang
  try { await api('app-locale', { locale: lang }) } catch { reportedLocale = '' }
}

const STYLES = `
.dcl-ask { position: relative; border: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.22)); border-radius: 14px; padding: 16px 44px 16px 18px; display: flex; flex-direction: column; gap: 10px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, Canvas)); color: var(--dsw-alias-label-primary, CanvasText); box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 6px 18px rgba(0,0,0,.06); }
.dcl-ask-close { position: absolute; top: 10px; right: 10px; width: 28px; height: 28px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-tertiary, #8a8f98); font-size: 20px; line-height: 1; cursor: pointer; }
.dcl-ask-close:hover:not(:disabled) { background: rgba(127,127,127,.12); color: var(--dsw-alias-label-primary, inherit); }
.dcl-ask-app { display: flex; align-items: center; gap: 10px; font-size: 13.5px; font-weight: 500; }
.dcl-icon { width: 28px; height: 28px; border-radius: 7px; flex: none; object-fit: contain; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 500; }
.dcl-icon.letter { background: var(--dsw-alias-bg-module-platform, rgba(127,127,127,.14)); color: var(--dsw-alias-label-secondary, #8a8f98); }
.dcl-ask-title { font-size: 14.5px; font-weight: 500; line-height: 22px; }
.dcl-ask-detail { font-size: 13px; line-height: 20px; white-space: pre-wrap; color: var(--dsw-alias-label-secondary, #8a8f98); max-height: 200px; overflow-y: auto; }
.dcl-ask-why { font-size: 12px; color: var(--dsw-alias-label-tertiary, #8a8f98); margin-top: -6px; }
.dcl-ask-risks { font-size: 12px; color: var(--dsw-alias-label-tertiary, #8a8f98); }
.dcl-ask-risks summary { cursor: pointer; width: fit-content; }
.dcl-ask-risks p { margin: 6px 0 0; line-height: 18px; }
.dcl-ask-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }
.dcl-opt { display: inline-flex; align-items: center; gap: 10px; height: 34px; padding: 0 12px; border-radius: 9px; border: 0; font: inherit; font-size: 13.5px; font-weight: 500; cursor: pointer; background: rgba(127,127,127,.12); color: var(--dsw-alias-label-primary, inherit); }
.dcl-opt:hover:not(:disabled) { background: rgba(127,127,127,.2); }
.dcl-opt.primary { background: var(--dsw-alias-label-primary, CanvasText); color: var(--dsw-alias-bg-base, Canvas); }
.dcl-opt.primary:hover:not(:disabled) { opacity: .9; }
.dcl-opt:disabled { opacity: .5; cursor: default; }
.dcl-keys { display: inline-flex; gap: 2px; margin-left: 2px; }
.dcl-keys kbd { font-family: inherit; font-size: 11.5px; font-weight: 500; line-height: 1; min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; border-radius: 5px;
  color: color-mix(in srgb, currentColor 62%, transparent); background: color-mix(in srgb, currentColor 8%, transparent); border: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
.dcl-opt.primary .dcl-keys kbd { color: color-mix(in srgb, currentColor 78%, transparent); background: color-mix(in srgb, currentColor 14%, transparent); border-color: color-mix(in srgb, currentColor 24%, transparent); }
.dcl { display: flex; flex-direction: column; max-width: 760px; color: var(--dsw-alias-label-primary); padding-bottom: 24px; }
.dcl-heading { margin: 0; font-size: 18px; font-weight: 600; line-height: 26px; }
.dcl-intro { color: var(--dsw-alias-label-tertiary); margin: 4px 0 8px; font-size: 13px; line-height: 20px; }
.dcl-row { border-bottom: .5px solid var(--dsw-alias-border-l2); display: flex; align-items: center; gap: 12px; padding: 14px 0; }
.dcl-row:last-child { border-bottom: none; }
.dcl-row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; padding-right: 24px; }
.dcl-row-title { font-size: 14px; line-height: 22px; }
.dcl-row-desc { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dcl-inline { margin: 6px 0 10px; }
.dcl-pointer { padding: 10px 14px; font-size: 13px; color: var(--dsw-alias-label-secondary, #8a8f98); }
.dcl-error { color: var(--dsw-alias-state-error-primary, #e5484d); font-size: 12px; margin: 8px 0 0; }
`

// ---- the approval card ----
// Official approval questions: application access, and (older and newer names) use of the system mouse and keyboard.
const IDS = new Set(['cua-app-access', 'cua-mouse-control', 'cua-system-input'])
const subscribers = new Set()
let version = 0
const bump = () => { version++; for (const fn of subscribers) fn() }
const subscribe = (fn) => { subscribers.add(fn); return () => subscribers.delete(fn) }
const getVersion = () => version
const useStore = (read) => { React.useSyncExternalStore(subscribe, getVersion); return read() }

/** The card currently open, which the shortcuts act on, and the questions already answered. */
let open
const answered = new Set()

const SHORTCUTS = [
  { id: 'cua-look.card.recommended', key: 'recommended', binding: { code: 'Enter', modifiers: ['primary', 'shift'] } },
  { id: 'cua-look.card.option1', key: 0, binding: { code: 'Digit1', modifiers: ['primary'] } },
  { id: 'cua-look.card.option2', key: 1, binding: { code: 'Digit2', modifiers: ['primary'] } },
  { id: 'cua-look.card.option3', key: 2, binding: { code: 'Digit3', modifiers: ['primary'] } },
  { id: 'cua-look.card.close', key: 'close', binding: { code: 'Period', modifiers: ['primary'] } },
]
// Default keys for the desktop app only: the web app accepts few combinations and would reject them.
const PROFILES = ['desktop:macos', 'desktop:windows', 'desktop:linux']
// Before DSH's shortcut service is ready, an empty catalog. Its snapshot must be the same array every time:
// React redraws whenever a snapshot changes, and a fresh [] on every read would redraw forever.
const NO_SHORTCUTS = Object.freeze([])
const EMPTY_CATALOG = { getSnapshot: () => NO_SHORTCUTS, subscribe: () => () => {} }
let shortcutCatalog = EMPTY_CATALOG
const useKeys = (id) => {
  const catalog = React.useSyncExternalStore(shortcutCatalog.subscribe, shortcutCatalog.getSnapshot)
  return (catalog ?? []).find(e => e.id === id)?.keys ?? []
}

const KEY_SYMBOLS = { Enter: '↩', Return: '↩', Backspace: '⌫', Delete: '⌦', Escape: 'esc', Esc: 'esc', Tab: '⇥', Space: '␣', Shift: '⇧', Cmd: '⌘', Command: '⌘', Ctrl: '⌃', Control: '⌃', Alt: '⌥', Option: '⌥' }
function Keycaps({ keys }) {
  if (!keys?.length) return null
  return h('span', { className: 'dcl-keys', 'aria-hidden': true }, keys.map((k, i) => h('kbd', { key: i }, KEY_SYMBOLS[k] ?? k)))
}

/** The official answers, with our wording, in the official order; the last one refuses. */
function cardModel(card, resolveText) {
  const s = t()
  const { item, intent } = card
  const shown = (official, fallback) => (typeof official === 'object' && official ? resolveText(official) : fallback)
  const options = [{ answer: intent.approve, label: shown(intent.display?.approve, s.allow) }]
  if (intent.always) options.push({ answer: intent.always, label: s.always })
  options.push({ answer: intent.reject, label: s.deny })
  // The recommendation marks one of them; "always" is never recommended.
  const pick = card.recommend?.pick
  const rec = pick === 'deny' ? options.length - 1 : 0
  return { options, rec, close: options.length - 1, why: card.recommend?.why ?? '', title: shown(intent.display?.question, item.question), detail: shown(intent.display?.detail, item.detail ?? '') }
}

function answer(card, value) {
  if (!card || answered.has(card.item.id + card.pending.key)) return
  const key = card.item.id + card.pending.key
  answered.add(key); bump()
  Promise.resolve().then(() => card.pending.answer({ answers: [{ id: card.item.id, selected: [value] }] }))
    .catch(() => { answered.delete(key); bump() })
}

function runShortcut(key, resolveText) {
  if (!open) return false
  const m = cardModel(open, resolveText)
  const index = key === 'recommended' ? m.rec : key === 'close' ? m.close : key
  const option = m.options[index]
  if (!option) return false
  answer(open, option.answer)
  return true
}

/** The app's icon as the official question gives it, or its first letter. */
function AppIcon({ subject }) {
  const icon = subject?.icon
  const src = typeof icon === 'string' ? icon : icon?.src ?? icon?.url ?? (icon?.data ? `data:${icon.mimeType ?? icon.mediaType ?? 'image/png'};base64,${icon.data}` : undefined)
  const [failed, setFailed] = useState(false)
  if (src && !failed && /^(data:|https?:|blob:|\/)/.test(src)) return h('img', { className: 'dcl-icon', src, alt: '', onError: () => setFailed(true) })
  return h('span', { className: 'dcl-icon letter', 'aria-hidden': true }, (subject?.name || '?').slice(0, 1).toUpperCase())
}

function OptionButton({ option, primary, shortcutId, disabled, onClick }) {
  const keys = useKeys(shortcutId)
  return h('button', { type: 'button', className: `dcl-opt${primary ? ' primary' : ''}`, disabled, title: keys.join('') || undefined, onClick },
    h('span', null, option.label), h(Keycaps, { keys }))
}

/** The card, drawn in the input area in front of the official one. */
/**
 * Where the card goes in the conversation: right after the part of the conversation that holds the newest tool
 * call (the whole step group, so collapsing the group does not hide the card). DSH's conversation has no slot for
 * that without replacing a row, so the card is mounted there. If the page's layout is not what this expects,
 * there is no place and the card stays in the input area.
 */
function useInlineHost(sessionId) {
  const [host, setHost] = useState(null)
  useEffect(() => {
    if (!sessionId || typeof document?.querySelectorAll !== 'function') return undefined
    let el
    const place = () => {
      const scope = document.querySelector(`[data-conversation-session="${String(sessionId).replace(/["\\]/g, '')}"]`) ?? document
      const rows = scope.querySelectorAll('[data-chat-call-id]')
      const row = rows[rows.length - 1]
      // The conversation itself, not a step group's inner list: a card inside a collapsible group would be hidden
      // with it. Mount after the item of the conversation that holds the running call (its whole step group).
      const flow = [...scope.querySelectorAll('[data-chat-flow]')].find(f => !f.closest('[data-step-process]'))
      let item = row
      while (item && flow && item.parentElement !== flow) item = item.parentElement
      if (!row || !flow || !item) { if (el) { el.remove(); el = undefined; setHost(null) } return }
      if (!el) { el = document.createElement('div'); el.className = 'dcl-inline'; el.dataset.cuaLookInline = '' }
      if (!el.isConnected || el.previousElementSibling !== item) { item.after(el); setHost(el); diag('inline', 'after the running step', `inline ${sessionId}`) }
    }
    place()
    const timer = setInterval(place, 500)
    return () => { clearInterval(timer); el?.remove(); setHost(null) }
  }, [sessionId])
  return host
}

/** The page's text translator, set when the plugin starts (official texts come in several languages). */
let cardResolveText = (text) => (typeof text === 'object' && text ? text[uiLocale().slice(0, 2)] ?? text.en ?? '' : text)

function ApprovalCard({ matched }) {
  const resolveText = cardResolveText
  const { pending, item, intent, sessionId } = matched
  const s = t()
  const [recommend, setRecommend] = useState(undefined)
  const app = intent.subject?.name ?? ''
  const card = { pending, item, intent, recommend }
  const host = useInlineHost(sessionId)
  // Ask for the recommendation.
  useEffect(() => {
    let live = true
    if (sessionId && item.id === 'cua-app-access') {
      api(`recommend?session=${encodeURIComponent(sessionId)}&app=${encodeURIComponent(app)}`)
        .then(r => { if (live) setRecommend(r.recommend ?? undefined) }).catch(() => {})
    }
    return () => { live = false }
  }, [sessionId, item.id, app])
  // The card the shortcuts act on: kept current on every draw without causing another one (a redraw here would loop).
  open = card
  useEffect(() => () => { if (open?.pending === pending) open = undefined }, [pending])
  const busy = useStore(() => answered.has(item.id + pending.key))
  const m = cardModel(card, resolveText)
  // Tell the plugin an approval waits, with the official answers, so the progress card can offer them too; an
  // answer picked there comes back here and goes to the official question like a click on this card.
  useEffect(() => {
    if (!sessionId) return undefined
    const text = [m.detail, m.why].filter(Boolean).join('\n\n')
    void api('pending', { sessionId, app: app || s.systemInput, title: m.title, text, options: m.options.map(o => ({ answer: o.answer, label: o.label })) }).catch(() => {})
    const timer = setInterval(() => {
      api(`decision?session=${encodeURIComponent(sessionId)}`).then(r => { if (r.answer) answer(card, r.answer) }).catch(() => {})
    }, 400)
    return () => { clearInterval(timer); void api('pending', { sessionId, app: null }).catch(() => {}) }
  }, [sessionId, pending.key, m.title, m.why, m.options.length])
  const closeKeys = useKeys('cua-look.card.close')
  // The recommended answer leads; the rest keep their order.
  const order = [m.rec, ...m.options.map((_, i) => i).filter(i => i !== m.rec)]
  const view = h('div', { className: 'dcl-ask', 'data-cua-look-card': item.id },
    h('button', {
      type: 'button', className: 'dcl-ask-close', disabled: busy, 'aria-label': s.deny,
      title: `${s.deny}${closeKeys.length ? ` (${closeKeys.join('')})` : ''}`, onClick: () => answer(card, intent.reject),
    }, '×'),
    app ? h('div', { className: 'dcl-ask-app' }, h(AppIcon, { subject: intent.subject }), h('span', null, app)) : null,
    h('div', { className: 'dcl-ask-title' }, m.title),
    m.detail ? h('div', { className: 'dcl-ask-detail' }, m.detail) : null,
    m.why ? h('div', { className: 'dcl-ask-why' }, m.why) : null,
    item.id === 'cua-app-access' ? h('details', { className: 'dcl-ask-risks' }, h('summary', null, s.risks), h('p', null, s.risksText)) : null,
    h('div', { className: 'dcl-ask-actions' }, order.map(i => h(OptionButton, {
      key: m.options[i].answer, option: m.options[i], primary: i === m.rec, disabled: busy,
      shortcutId: i === m.rec ? 'cua-look.card.recommended' : `cua-look.card.option${i + 1}`,
      onClick: () => answer(card, m.options[i].answer),
    }))))
  // In the conversation, after the running call; the input area then only points at it.
  if (host) return h(React.Fragment, null, ReactDOM.createPortal(view, host), h('div', { className: 'dcl-pointer' }, '↑ ', s.answerAbove))
  return view
}

function selectApproval({ sessionId, pendingInteraction: p }) {
  if (p?.kind === 'question') diag('question', `${(p.questions ?? []).map(q => q.id).join(',')} intent=${p.questions?.[0]?.intent?.kind ?? 'none'}`, `q ${p.key}`)
  if (p?.kind !== 'question' || p.questions?.length !== 1) return null
  const item = p.questions[0]
  if (!IDS.has(item.id) || item.intent?.kind !== 'approval') return null
  diag('matched', `${item.id} session=${sessionId ? 'yes' : 'no'}`, `m ${p.key}`)
  return { pending: p, item, intent: item.intent, sessionId }
}

/** If the full card fails to draw, record why and show a plain card with the same official answers. */
class SafeApprovalCard extends React.Component {
  constructor(props) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error) { diag('render-error', error?.message ?? String(error)) }
  render() {
    if (!this.state.failed) return h(ApprovalCard, this.props)
    const { pending, item, intent } = this.props.matched
    const s = t()
    const pick = (value) => { void Promise.resolve().then(() => pending.answer({ answers: [{ id: item.id, selected: [value] }] })) }
    const plain = (label, value, primary) => h('button', { type: 'button', className: `dcl-opt${primary ? ' primary' : ''}`, onClick: () => pick(value) }, label)
    return h('div', { className: 'dcl-ask' },
      h('div', { className: 'dcl-ask-title' }, item.question),
      item.detail ? h('div', { className: 'dcl-ask-detail' }, item.detail) : null,
      h('div', { className: 'dcl-ask-actions' }, plain(s.allow, intent.approve, true), intent.always ? plain(s.always, intent.always) : null, plain(s.deny, intent.reject)))
  }
}

// ---- settings: a short section in DSH's own style ----
function Row({ title, desc, children }) {
  return h('div', { className: 'dcl-row' },
    h('div', { className: 'dcl-row-text' }, h('div', { className: 'dcl-row-title' }, title), desc ? h('div', { className: 'dcl-row-desc' }, desc) : null),
    children)
}

function LookSection() {
  const s = t()
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try { setState(await api('state')); setError('') } catch (e) { setError(e.message) }
  }, [])
  useEffect(() => { void reportAppLocale(); void load() }, [load])
  const set = async (name, value) => {
    setBusy(true)
    try { await api('setting', { name, value }); await load() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const flag = (name) => h(Switch, { checked: Boolean(state?.flags?.[name]), disabled: busy || !state, label: s[name], onChange: (v) => { void set(name, v) } })
  return h('div', { className: 'dcl' },
    h('h2', { className: 'dcl-heading' }, s.title),
    h('p', { className: 'dcl-intro' }, s.intro),
    error ? h('div', { className: 'dcl-error' }, error) : null,
    h(Row, { title: s.card, desc: s.cardDesc }, flag('card')),
    h(Row, { title: s.fold, desc: s.foldDesc }, flag('fold')),
    h(Row, { title: s.recommend, desc: s.recommendDesc }, flag('recommend')))
}

function Icon({ size = 16 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
    h('rect', { x: 1.5, y: 2.5, width: 13, height: 9, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('path', { d: 'M6 14h4M8 11.5V14', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
    h('circle', { cx: 11.2, cy: 5.3, r: 1.4, fill: 'currentColor' }))
}

/** Services this page part uses; DSH only lets a plugin reach the services it declares. */
exports.inject = ['slots', 'locale', 'shortcuts']

exports.apply = function apply(ctx) {
  const style = document.createElement('style')
  style.dataset.plugin = 'dsh-cua-look'
  style.textContent = STYLES
  document.head.append(style)
  ctx.effect(() => () => { style.remove() }, 'dsh-cua-look: styles')
  void reportAppLocale()
  diag('loaded', `locale=${uiLocale()} slots=${(() => { try { return typeof ctx.slots?.inject } catch (e) { return `error: ${e?.message}` } })()}`)

  // The official card registers at priority -1; the lowest number renders, so this card comes first and the
  // official one stays as the fallback for anything this card does not recognise.
  // DSH's translator when the plugin may use it; reading a service it did not declare can throw, so fall back to
  // picking the right language from the official text ourselves.
  const resolveText = (text) => {
    if (typeof text !== 'object' || !text) return text ?? ''
    try { if (ctx.locale?.resolveText) return ctx.locale.resolveText(text) } catch { /* not available here */ }
    return text[uiLocale() === 'zh-CN' ? 'zh' : 'en'] ?? text[uiLocale()] ?? text.en ?? ''
  }
  // Registered the same way as cards that are known to work: the text translator reaches the card through this
  // scope, not through an `inject` option.
  cardResolveText = resolveText
  const register = (slot, make) => ctx.slots.inject(slot, () => {
    diag('inject', slot)
    try {
      const dispose = make()
      diag('registered', slot)
      return dispose
    } catch (error) {
      diag('register-error', `${slot}: ${error?.message ?? error}`)
      throw error
    }
  })
  register('conversation.composer', () => ctx.slots.register({ name: 'conversation.composer', priority: -2, select: selectApproval }, SafeApprovalCard))

  register('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'dsh-cua-look', order: 62, label: () => t().nav }, LookSection))
  register('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: 'dsh-cua-look', key: 'dsh-cua-look' }, Icon))

  ctx.inject(['shortcuts'], (scope) => {
    shortcutCatalog = scope.shortcuts.catalog
    bump()
    for (const sc of SHORTCUTS) {
      const command = (defaults) => ({
        id: sc.id, label: () => t().shortcuts[sc.key === 'recommended' || sc.key === 'close' ? sc.key : `option${sc.key + 1}`],
        aliases: [], defaults, regions: ['page', 'editable', 'terminal'], modals: [],
        resolve: () => (open ? { status: 'handled', run: () => { runShortcut(sc.key, resolveText) } } : { status: 'pass' }),
      })
      scope.effect(() => {
        // Try the default on every desktop platform, then on this Mac alone; if it is taken, register the command
        // unbound so the user can pick keys in DSH's keyboard settings.
        for (const profiles of [PROFILES, ['desktop:macos'], []]) {
          try { return scope.shortcuts.register(command(Object.fromEntries(profiles.map(p => [p, sc.binding])))) } catch (error) {
            if (profiles.length === 0) { console.warn(`dsh-cua-look: shortcut ${sc.id}:`, error); return () => {} }
          }
        }
        return () => {}
      }, `dsh-cua-look: shortcut ${sc.id}`)
    }
    scope.effect(() => () => { shortcutCatalog = EMPTY_CATALOG; bump() }, 'dsh-cua-look: shortcut catalog')
  })
}
return module.exports}});
