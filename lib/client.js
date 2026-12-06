window.__ModuleLoader__.load({id:"dsh-computer-use",factory:require=>{var module={exports:{}};var exports=module.exports;
// Settings → Computer Use: macOS permissions, apps you always allow (revoke), stop everything, and the
// recent action log. Written directly in the DSH client module format (no build step).
const React = require('react')
const { Button, Switch, Menu, Modal } = require('@deepseek-ai/dsh-client-ui-primitives')
const h = React.createElement
const { useEffect, useState, useCallback } = React

// ---- i18n: English by default, Simplified Chinese supported ----
// The language comes from the plugin setting ('en', 'zh-CN' or 'auto', the default); with 'auto' everything
// follows DSH's own interface language, which this page reports to the plugin. The last value is cached so the navigation label is right before the page loads.
const LANGUAGE_KEY = 'dsh-computer-use.language'
let languageSetting = (() => { try { return localStorage.getItem(LANGUAGE_KEY) || 'auto' } catch { return 'auto' } })()
const uiLocale = () => (/^zh/i.test(document.documentElement.lang || navigator.language || '') ? 'zh-CN' : 'en')
const locale = () => (languageSetting === 'auto' ? uiLocale() : languageSetting === 'zh-CN' ? 'zh-CN' : 'en')
function setLanguageSetting(value) {
  languageSetting = value
  try { localStorage.setItem(LANGUAGE_KEY, value) } catch { /* private mode */ }
}

const MESSAGES = {
  en: {
    nav: 'Computer Use', title: 'Computer Use',
    intro: 'Manage how DeepSeek uses apps on this Mac',
    tabs: { apps: 'Apps', history: 'History', safeguards: 'Safeguards', permissions: 'Permissions', general: 'General' },
    using: 'DeepSeek is using your computer', fullControl: 'DeepSeek has full-screen control', stop: 'Stop',
    alwaysAllow: 'Always allow', alwaysAllowItem: 'Used without asking',
    neverAllow: 'Never allow', neverAllowItem: 'Never used',
    addApp: 'Add app', remove: 'Remove {app}',
    pickTitle: 'Choose an app', search: 'Search apps', cancel: 'Cancel', cannotAllow: 'Can\'t be allowed', loading: 'Loading…',
    record: 'Keep history', recordDesc: 'Record each action. Typed text is never recorded.',
    learn: 'Learn from history', learnDesc: 'Remind DeepSeek what worked before in each app.',
    historyFile: 'History file', historyFileDesc: 'Every recorded action, newest first.', open: 'Open',
    clear: 'Clear history', clearDesc: 'Delete everything recorded so far.', clearConfirm: 'Clear the history? This can\'t be undone.', clearButton: 'Clear',
    example: 'Example', safeguardsFile: 'Safeguards file', safeguardsFileDesc: 'All rules with examples, in one document.',
    ax: 'Accessibility', axDesc: 'To click, type and read controls.',
    sr: 'Screen Recording', srDesc: 'To take screenshots. Restart DeepSeek Harness after allowing it.',
    granted: 'Allowed', missing: 'Not allowed', openSettings: 'Open Settings', reset: 'Reset',
    resetTitle: 'Reset {what}?', resetDesc: 'DeepSeek Harness loses this permission until you allow it again in System Settings, which opens next. Use this when it shows as allowed but doesn\'t work.',
    closeTabs: 'Close tabs after a task', closeTabsDesc: 'Only the tabs DeepSeek opened.',
    language: 'Language', languageDesc: 'For cards, the live view and this page.',
    languages: { en: 'English', 'zh-CN': '简体中文 (Simplified Chinese)', auto: 'Same as DeepSeek Harness' },
    call: {
      access: 'Computer use access', accessFor: 'Computer use access: {apps}', full: 'Full-screen control',
      waiting: 'Waiting…', allowed: 'Allowed', denied: 'Not allowed', partly: 'Partly allowed', failed: 'Failed',
      answerAbove: 'Answer in the conversation above', answered: 'Answered',
      shortcuts: { recommended: 'Computer use: choose the recommended answer', option1: 'Computer use: choose answer 1', option2: 'Computer use: choose answer 2', option3: 'Computer use: choose answer 3', close: 'Computer use: close the card (deny)' },
    },
  },
  'zh-CN': {
    nav: '电脑操作', title: '电脑操作',
    intro: '管理 DeepSeek 如何使用这台 Mac 上的应用',
    tabs: { apps: '应用', history: '历史', safeguards: '安全规则', permissions: '权限', general: '通用' },
    using: 'DeepSeek 正在使用你的电脑', fullControl: 'DeepSeek 正在全屏控制', stop: '停止',
    alwaysAllow: '始终允许', alwaysAllowItem: '直接使用，不再询问',
    neverAllow: '始终禁止', neverAllowItem: '永远不会使用',
    addApp: '添加应用', remove: '移除 {app}',
    pickTitle: '选择应用', search: '搜索应用', cancel: '取消', cannotAllow: '不能允许', loading: '加载中…',
    record: '保留历史', recordDesc: '记录每一步操作；输入的文字不会被记录。',
    learn: '从历史中学习', learnDesc: '提醒 DeepSeek 每个应用里以前哪些做法有效。',
    historyFile: '历史文件', historyFileDesc: '所有记录的操作，最新的在前。', open: '打开',
    clear: '清除历史', clearDesc: '删除目前记录的全部内容。', clearConfirm: '要清除历史吗？清除后无法恢复。', clearButton: '清除',
    example: '例如', safeguardsFile: '安全规则文件', safeguardsFileDesc: '全部规则和例子，汇总在一个文档里。',
    ax: '辅助功能', axDesc: '用于点击、输入和读取控件。',
    sr: '屏幕录制', srDesc: '用于截图。授权后需重启 DeepSeek Harness。',
    granted: '已允许', missing: '未允许', openSettings: '打开设置', reset: '重置',
    resetTitle: '重置{what}？', resetDesc: 'DeepSeek Harness 会失去这项权限，直到你在随后打开的系统设置中重新允许。适用于显示已允许却不起作用的情况。',
    closeTabs: '任务结束后关闭标签页', closeTabsDesc: '只关闭 DeepSeek 打开的标签页。',
    language: '语言', languageDesc: '用于确认卡片、实时视图和本页。',
    languages: { en: 'English（英语）', 'zh-CN': '简体中文', auto: '与 DeepSeek Harness 一致' },
    call: {
      access: '电脑操作权限', accessFor: '电脑操作权限：{apps}', full: '全屏控制',
      waiting: '等待中…', allowed: '已允许', denied: '未允许', partly: '部分允许', failed: '出错了',
      answerAbove: '请在上方对话中确认', answered: '已回答',
      shortcuts: { recommended: '电脑操作：选择推荐的回答', option1: '电脑操作：选择第 1 个回答', option2: '电脑操作：选择第 2 个回答', option3: '电脑操作：选择第 3 个回答', close: '电脑操作：关闭确认卡片（拒绝）' },
    },
  },
}
/** The strings of the current locale; `fill` replaces {placeholders}. */
const t = () => MESSAGES[locale()] ?? MESSAGES.en
const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])))


const api = async (path, payload) => {
  const url = new URL(`api/computer-use/${path}`, document.baseURI).toString()
  const res = await fetch(url, payload === undefined
    ? { credentials: 'same-origin', cache: 'no-store' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  const body = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
  return body
}

const STYLES = `
.dcu { display: flex; flex-direction: column; max-width: 760px; color: var(--dsw-alias-label-primary); padding-bottom: 24px; }
.dcu-heading { margin: 0; font-size: 18px; font-weight: 600; line-height: 26px; }
.dcu-intro { color: var(--dsw-alias-label-tertiary); margin: 4px 0 0; font-size: 13px; line-height: 20px; }
.dcu-live { display: flex; align-items: center; gap: 10px; margin-top: 14px; padding: 10px 12px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-module-platform); font-size: 13px; }
.dcu-live span { flex: 1; }
.dcu-tabs { border-bottom: .5px solid var(--dsw-alias-border-l2); display: flex; align-items: flex-end; gap: 22px; margin: 16px 0 4px; }
.dcu-tab { color: var(--dsw-alias-label-tertiary); font: inherit; cursor: pointer; background: 0 0; border: 0; padding: 7px 1px 9px; font-size: 13px; line-height: 20px; position: relative; }
.dcu-tab[data-active=true] { color: var(--dsw-alias-label-primary); }
@media (hover: hover) { .dcu-tab:hover { color: var(--dsw-alias-label-primary); } }
.dcu-tab[data-active=true]:after { background: var(--dsw-alias-label-primary); content: ""; border-radius: 2px 2px 0 0; height: 2px; position: absolute; bottom: -1px; left: 0; right: 0; }
.dcu-section { display: flex; flex-direction: column; }
.dcu-section + .dcu-section { margin-top: 24px; }
.dcu-section-title { margin: 16px 0 0; font-size: 14px; font-weight: 500; line-height: 20px; }
.dcu-row { border-bottom: .5px solid var(--dsw-alias-border-l2); display: flex; align-items: center; gap: 12px; padding: 14px 0; }
.dcu-section > .dcu-row:last-child { border-bottom: none; }
.dcu-row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; padding-right: 24px; }
.dcu-row-title { font-size: 14px; line-height: 22px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: flex; align-items: center; gap: 8px; }
.dcu-row-desc { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dcu-row-actions { display: flex; align-items: center; gap: 8px; flex: none; white-space: nowrap; }
.dcu-row.add { cursor: pointer; color: var(--dsw-alias-label-secondary); border: 0; background: 0 0; font: inherit; width: 100%; text-align: left; }
@media (hover: hover) { .dcu-row.add:hover { color: var(--dsw-alias-label-primary); } }
.dcu-icon { width: 32px; height: 32px; border-radius: 8px; flex: none; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 500; object-fit: contain; }
.dcu-icon.letter { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); }
.dcu-icon.plus { background: var(--dsw-alias-bg-module-platform); font-size: 18px; font-weight: 400; }
.dcu-trash { width: 30px; height: 30px; border-radius: 8px; border: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; color: var(--dsw-alias-state-error-primary, #e5484d); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5484d) 14%, transparent); }
@media (hover: hover) { .dcu-trash:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5484d) 22%, transparent); } }
.dcu-dot { width: 8px; height: 8px; border-radius: 4px; flex: none; background: var(--dsw-alias-state-warning-primary, #d9822b); }
.dcu-dot.on { background: var(--dsw-alias-state-success-primary, #2fa84f); }
.dcu-muted { color: var(--dsw-alias-label-tertiary); font-size: 13px; line-height: 20px; }
.dcu-error { color: var(--dsw-alias-state-error-primary, #e5484d); font-size: 12px; line-height: 18px; margin: 8px 0 0; }
.dcu-rule { border-bottom: .5px solid var(--dsw-alias-border-l2); padding: 14px 0; display: flex; flex-direction: column; gap: 4px; }
.dcu-rule:last-child { border-bottom: none; }
.dcu-rule-title { font-size: 14px; line-height: 22px; }
.dcu-rule-text { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.dcu-rule-example { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); border-left: 2px solid var(--dsw-alias-border-l3); padding-left: 10px; margin-top: 2px; }
.dcu-selector { border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-module-platform); height: 36px; font: inherit; color: var(--dsw-alias-label-primary); cursor: pointer; border: none; display: inline-flex; align-items: center; gap: 12px; padding: 0 14px; font-size: 14px; line-height: 22px; }
.dcu-selector:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
@media (hover: hover) { .dcu-selector:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.dcu-search { box-sizing: border-box; border: .5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-3); width: 100%; height: 34px; font: inherit; color: var(--dsw-alias-label-primary); padding: 0 12px; font-size: 13px; outline: none; }
.dcu-search:focus-visible { border-color: var(--dsw-alias-state-business-primary); }
.dcu-pick-list { max-height: 340px; overflow-y: auto; margin-top: 8px; display: flex; flex-direction: column; }
.dcu-pick { display: flex; width: 100%; align-items: center; gap: 10px; padding: 6px 8px; border: 0; background: transparent; border-radius: var(--dsw-radius-md); font: inherit; font-size: 13px; line-height: 20px; color: inherit; cursor: pointer; text-align: left; }
.dcu-pick .dcu-icon { width: 24px; height: 24px; border-radius: 6px; font-size: 11px; }
.dcu-pick span.name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dcu-pick small { color: var(--dsw-alias-label-tertiary); font-size: 12px; flex: none; }
.dcu-pick:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
@media (hover: hover) { .dcu-pick:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.dcu-call { display: flex; flex-direction: column; gap: 8px; margin: 2px 0; }
.dcu-call-head { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--dsw-alias-label-secondary, #8a8f98); }
.dcu-call-head strong { font-weight: 500; color: var(--dsw-alias-label-primary, inherit); }
.dcu-call-status { margin-left: auto; font-size: 12px; }
.dcu-ask { position: relative; border: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.22)); border-radius: 14px; padding: 16px 44px 16px 18px; display: flex; flex-direction: column; gap: 10px; background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, Canvas)); color: var(--dsw-alias-label-primary, CanvasText); box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 6px 18px rgba(0,0,0,.06); }
.dcu-ask-close { position: absolute; top: 10px; right: 10px; width: 28px; height: 28px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-tertiary, #8a8f98); font-size: 20px; line-height: 1; cursor: pointer; }
.dcu-ask-close:hover { background: rgba(127,127,127,.12); color: var(--dsw-alias-label-primary, inherit); }
.dcu-ask-detail { font-size: 13.5px; line-height: 21px; white-space: pre-wrap; color: var(--dsw-alias-label-secondary, #8a8f98); max-height: 260px; overflow-y: auto; }
.dcu-ask-title { font-size: 14.5px; font-weight: 500; line-height: 22px; color: var(--dsw-alias-label-primary, inherit); }
.dcu-ask-why { font-size: 12px; color: var(--dsw-alias-label-tertiary, #8a8f98); margin-top: -6px; }
.dcu-ask-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }
.dcu-opt { display: inline-flex; align-items: center; gap: 10px; font-weight: 500; height: 34px; padding: 0 12px; border-radius: 9px; border: 0; font: inherit; font-size: 13.5px; cursor: pointer; background: rgba(127,127,127,.12); color: var(--dsw-alias-label-primary, inherit); }
.dcu-opt:hover:not(:disabled) { background: rgba(127,127,127,.2); }
.dcu-opt.primary { background: var(--dsw-alias-label-primary, CanvasText); color: var(--dsw-alias-bg-base, Canvas); }
.dcu-opt.primary:hover:not(:disabled) { opacity: .9; }
.dcu-opt:disabled { opacity: .5; cursor: default; }
.dcu-keys { display: inline-flex; gap: 2px; margin-left: 2px; }
.dcu-keys kbd { font-family: inherit; font-size: 11.5px; font-weight: 500; line-height: 1; min-width: 18px; height: 18px; padding: 0 4px; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; border-radius: 5px;
  color: color-mix(in srgb, currentColor 62%, transparent); background: color-mix(in srgb, currentColor 8%, transparent); border: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
.dcu-opt.primary .dcu-keys kbd { color: color-mix(in srgb, currentColor 78%, transparent); background: color-mix(in srgb, currentColor 14%, transparent); border-color: color-mix(in srgb, currentColor 24%, transparent); }
.dcu-pointer { padding: 12px 16px; font-size: 13px; color: var(--dsw-alias-label-secondary, #8a8f98); }
.dcu-ask.compact { padding: 10px 44px 10px 14px; gap: 8px; }
.dcu-ask.compact .dcu-ask-title { font-size: 13.5px; }
`

function Row({ title, desc, lead, children }) {
  return h('div', { className: 'dcu-row' },
    lead ?? null,
    h('div', { className: 'dcu-row-text' },
      h('div', { className: 'dcu-row-title' }, title),
      desc ? h('div', { className: 'dcu-row-desc' }, desc) : null),
    children ? h('div', { className: 'dcu-row-actions' }, children) : null)
}

function Section({ title, children }) {
  return h('section', { className: 'dcu-section' }, title ? h('h3', { className: 'dcu-section-title' }, title) : null, children)
}

const Chevron = () => h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
  h('path', { d: 'M3 4.5L6 7.5L9 4.5', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }))
const TrashIcon = () => h('svg', { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
  h('path', { d: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.2c.05.7.6 1.3 1.3 1.3h3.2c.7 0 1.25-.6 1.3-1.3l.6-8.2M7 7v4.5M9 7v4.5', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }))

// App icons, fetched once per app from the plugin (the helper draws them from the app bundle).
const iconCache = new Map()
function AppIcon({ app }) {
  const [src, setSrc] = useState(() => iconCache.get(app.path))
  useEffect(() => {
    if (!app.path || iconCache.has(app.path)) return
    let live = true
    api('icon', { path: app.path }).then(r => {
      const url = r.data ? `data:image/png;base64,${r.data}` : ''
      iconCache.set(app.path, url)
      if (live) setSrc(url)
    }).catch(() => iconCache.set(app.path, ''))
    return () => { live = false }
  }, [app.path])
  return src ? h('img', { className: 'dcu-icon', src, alt: '' }) : h('span', { className: 'dcu-icon letter', 'aria-hidden': true }, (app.name || '?').slice(0, 1).toUpperCase())
}

/** The language choice, drawn like DSH's own selectors. */
function LanguageMenu({ value, disabled, onSelect }) {
  const [open, setOpen] = useState(false)
  const s = t()
  return h(Menu, {
    open, onClose: () => setOpen(false), portal: true, align: 'end', selectedId: value,
    items: ['auto', 'en', 'zh-CN'].map(id => ({ id, label: s.languages[id] })),
    onSelect: (id) => { setOpen(false); onSelect(id) },
    anchor: h('button', { type: 'button', className: 'dcu-selector', disabled, 'aria-label': s.language, 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(!open) },
      s.languages[value] ?? s.languages.auto, h(Chevron)),
  })
}

/** Pick an installed or running app for one of the two lists. */
function AppPicker({ mode, exclude, onPick, onClose }) {
  const s = t()
  const [apps, setApps] = useState(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { api('apps').then(r => setApps(r.apps)).catch(e => setError(e.message)) }, [])
  const q = query.trim().toLowerCase()
  const shown = (apps ?? []).filter(a => !exclude.has(a.key) && (!q || a.name.toLowerCase().includes(q) || (a.bundleId ?? '').toLowerCase().includes(q)))
  return h(Modal, {
    open: true, title: s.pickTitle, description: mode === 'allow' ? s.alwaysAllow : s.neverAllow, closeLabel: s.cancel, onClose,
    footer: h(Button, { variant: 'outline', onClick: onClose }, s.cancel),
    children: h('div', null,
      h('input', { className: 'dcu-search', placeholder: s.search, value: query, autoFocus: true, onChange: (ev) => setQuery(ev.target.value) }),
      error ? h('div', { className: 'dcu-error' }, error) : null,
      h('div', { className: 'dcu-pick-list' },
        apps === null ? h('div', { className: 'dcu-muted' }, s.loading)
          : shown.slice(0, 200).map(a => {
            const blocked = mode === 'allow' && !a.allowable
            return h('button', { key: a.key, type: 'button', className: 'dcu-pick', disabled: blocked, onClick: () => onPick(a) },
              h(AppIcon, { app: a }), h('span', { className: 'name' }, a.name), blocked ? h('small', null, s.cannotAllow) : null)
          }))),
  })
}

/** Ask before something that cannot be undone from this page. */
function Confirm({ title, description, action, onConfirm, onClose }) {
  const s = t()
  return h(Modal, {
    open: true, title, description, closeLabel: s.cancel, onClose,
    footer: h(React.Fragment, null,
      h(Button, { variant: 'outline', 'data-modal-autofocus': true, onClick: onClose }, s.cancel),
      h(Button, { variant: 'primary', onClick: () => { onClose(); onConfirm() } }, action)),
  })
}

function AppsTab({ state, busy, act }) {
  const s = t()
  const [picker, setPicker] = useState(null)
  const listed = new Set([...state.always, ...(state.never ?? [])].map(a => a.key))
  const list = (apps, desc, onRemove, mode) => [
    ...apps.map(app => h(Row, { key: app.key, lead: h(AppIcon, { app }), title: app.name, desc },
      h('button', { type: 'button', className: 'dcu-trash', disabled: busy, 'aria-label': fill(s.remove, { app: app.name }), title: fill(s.remove, { app: app.name }), onClick: () => onRemove(app) }, h(TrashIcon)))),
    h('button', { key: `add-${mode}`, type: 'button', className: 'dcu-row add', disabled: busy, onClick: () => setPicker(mode) },
      h('span', { className: 'dcu-icon plus', 'aria-hidden': true }, '+'), h('span', { className: 'dcu-row-title' }, s.addApp)),
  ]
  return h(React.Fragment, null,
    h(Section, { title: s.alwaysAllow }, ...list(state.always, s.alwaysAllowItem, app => act('revoke', { key: app.key }), 'allow')),
    h(Section, { title: s.neverAllow }, ...list(state.never ?? [], s.neverAllowItem, app => act('unblock', { key: app.key }), 'block')),
    picker ? h(AppPicker, {
      mode: picker, exclude: listed, onClose: () => setPicker(null),
      onPick: (app) => { setPicker(null); void act(picker === 'allow' ? 'allow' : 'block', { app: app.bundleId || app.path }) },
    }) : null)
}

function HistoryTab({ state, busy, act }) {
  const s = t()
  const [confirm, setConfirm] = useState(false)
  return h(Section, null,
    h(Row, { title: s.record, desc: s.recordDesc },
      h(Switch, { checked: state.history !== false, disabled: busy, label: s.record, onChange: (v) => { void act('setting', { name: 'history', value: v }) } })),
    h(Row, { title: s.learn, desc: s.learnDesc },
      h(Switch, { checked: Boolean(state.learn), disabled: busy || state.history === false, label: s.learn, onChange: (v) => { void act('setting', { name: 'learn', value: v }) } })),
    h(Row, { title: s.historyFile, desc: s.historyFileDesc },
      h(Button, { variant: 'outline', size: 'sm', onClick: () => act('open-record', { kind: 'history', language: locale() }) }, s.open)),
    h(Row, { title: s.clear, desc: s.clearDesc },
      h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => setConfirm(true) }, s.clearButton)),
    confirm ? h(Confirm, { title: s.clear, description: s.clearConfirm, action: s.clearButton, onConfirm: () => act('clear-history'), onClose: () => setConfirm(false) }) : null)
}

function SafeguardsTab({ act }) {
  const s = t()
  const lang = locale()
  const [data, setData] = useState(null)
  useEffect(() => { api(`safeguards?locale=${lang}`).then(setData).catch(() => setData({ rules: [] })) }, [lang])
  if (!data) return h('p', { className: 'dcu-muted' }, s.loading)
  return h(React.Fragment, null,
    h(Section, null,
      h(Row, { title: s.safeguardsFile, desc: s.safeguardsFileDesc },
        h(Button, { variant: 'outline', size: 'sm', onClick: () => act('open-record', { kind: 'safeguards', language: lang }) }, s.open))),
    h(Section, null, ...data.rules.map(r => h('div', { key: r.what, className: 'dcu-rule' },
      h('div', { className: 'dcu-rule-title' }, r.what),
      h('div', { className: 'dcu-rule-text' }, r.rule),
      h('div', { className: 'dcu-rule-example' }, `${s.example}: ${r.example}`)))),
    h('p', { className: 'dcu-muted', style: { margin: '12px 0 0' } }, data.idleRelease))
}

function PermissionsTab({ state, busy, act }) {
  const s = t()
  const [reset, setReset] = useState(null)
  const row = (kind, title, desc, value) => h(Row, {
    key: kind, title: h(React.Fragment, null, h('span', { className: `dcu-dot${value ? ' on' : ''}`, 'aria-hidden': true }), title),
    desc: `${value === true ? s.granted : value === false ? s.missing : ''}${value === undefined || value === null ? '' : ' · '}${desc}`,
  },
  value === false ? h(Button, { variant: 'outline', size: 'sm', onClick: () => act('permissions', { open: kind }) }, s.openSettings) : null,
  h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => setReset({ kind, title }) }, s.reset))
  return h(Section, null,
    row('accessibility', s.ax, s.axDesc, state.permissions.accessibility),
    row('screen', s.sr, s.srDesc, state.permissions.screenRecording),
    reset ? h(Confirm, { title: fill(s.resetTitle, { what: reset.title }), description: s.resetDesc, action: s.reset, onConfirm: () => act('reset-permission', { kind: reset.kind }), onClose: () => setReset(null) }) : null)
}

function GeneralTab({ state, busy, act }) {
  const s = t()
  return h(Section, null,
    h(Row, { title: s.language, desc: s.languageDesc },
      h(LanguageMenu, { value: state.language || 'auto', disabled: busy, onSelect: (v) => { setLanguageSetting(v); void act('language', { language: v }) } })),
    h(Row, { title: s.closeTabs, desc: s.closeTabsDesc },
      h(Switch, { checked: Boolean(state.closeTabs), disabled: busy, label: s.closeTabs, onChange: (v) => { void act('setting', { name: 'closeTabs', value: v }) } })))
}

const TABS = ['apps', 'history', 'safeguards', 'permissions', 'general']

function ComputerUseSection() {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState('apps')
  const s = t()

  const load = useCallback(async () => {
    try {
      const next = await api('state')
      if (next.language && next.language !== languageSetting) setLanguageSetting(next.language)
      setState(next)
      setError('')
    } catch (e) { setError(e.message) }
  }, [])
  useEffect(() => {
    void reportAppLocale()
    void load()
    const timer = setInterval(load, 4000)
    const onFocus = () => { void load() }
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus) }
  }, [load])

  const act = async (path, payload) => {
    setBusy(true)
    try { await api(path, payload ?? {}); await load() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  const head = [h('h2', { key: 'h', className: 'dcu-heading' }, s.title), h('p', { key: 'p', className: 'dcu-intro' }, s.intro)]
  if (!state) return h('div', { className: 'dcu' }, ...head, error ? h('div', { className: 'dcu-error' }, error) : null)

  const live = state.active.live
  const full = state.active.fullControl.length > 0
  const props = { state, busy, act }
  return h('div', { className: 'dcu' },
    ...head,
    live || full ? h('div', { className: 'dcu-live', role: 'status' },
      h('span', { className: 'dcu-dot on', style: { flex: 'none' }, 'aria-hidden': true }), h('span', null, full ? s.fullControl : s.using),
      h(Button, { variant: 'outline', size: 'sm', disabled: busy, onClick: () => act('stop') }, s.stop)) : null,
    error ? h('div', { className: 'dcu-error' }, error) : null,
    h('div', { className: 'dcu-tabs', role: 'tablist' }, ...TABS.map(id => h('button', {
      key: id, type: 'button', role: 'tab', className: 'dcu-tab', 'data-active': tab === id, 'aria-selected': tab === id, onClick: () => setTab(id),
    }, s.tabs[id]))),
    tab === 'apps' ? h(AppsTab, props)
      : tab === 'history' ? h(HistoryTab, props)
        : tab === 'safeguards' ? h(SafeguardsTab, props)
          : tab === 'permissions' ? h(PermissionsTab, props)
            : h(GeneralTab, props))
}

/** Tell the plugin which language DSH's interface is in, for "Same as DeepSeek Harness". */
let reportedLocale = ''
async function reportAppLocale() {
  const lang = uiLocale()
  if (lang === reportedLocale) return
  reportedLocale = lang
  try { await api('app-locale', { locale: lang }) } catch { reportedLocale = '' }
}

function Icon({ size = 16, active = false }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, style: { display: 'block', opacity: active ? 1 : 0.85 } },
    h('rect', { x: 1.5, y: 2.5, width: 13, height: 9, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.3 }),
    h('path', { d: 'M6 14h4M8 11.5V14', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
    h('path', { d: 'M7 5l3.6 1.3-1.5.6-.6 1.5L7 5z', fill: 'currentColor' }))
}

// ---- cards in the conversation ----
// The server asks through DSH's question channel with ids "cu-<kind>:<callId>". Our composer entry picks those
// questions up and publishes them here; the row of the tool call they belong to draws the card inside the
// conversation, and the composer keeps a one-line version. Buttons answer through DSH's own channel (the
// same one its cards use), never through the plugin's HTTP routes.
const CARD_ID = /^cu-([a-z]+)(?::(.+))?$/
const cards = new Map() // callId -> { pending, item }
const inline = new Map() // callId -> number of mounted rows showing it
const subscribers = new Set()
const notify = () => { for (const fn of subscribers) fn() }
let version = 0
const bump = () => { version++; notify() }
const subscribe = (fn) => { subscribers.add(fn); return () => subscribers.delete(fn) }
const useStore = (read) => { React.useSyncExternalStore(subscribe, () => version); return read() }

// ---- keyboard: commands registered with DSH's shortcut settings, so the user can rebind them there ----
const SHORTCUTS = [
  { id: 'computer-use.card.recommended', key: 'recommended', binding: { code: 'Enter', modifiers: ['primary', 'shift'] } },
  { id: 'computer-use.card.option1', key: 0, binding: { code: 'Digit1', modifiers: ['primary'] } },
  { id: 'computer-use.card.option2', key: 1, binding: { code: 'Digit2', modifiers: ['primary'] } },
  { id: 'computer-use.card.option3', key: 2, binding: { code: 'Digit3', modifiers: ['primary'] } },
  { id: 'computer-use.card.close', key: 'close', binding: { code: 'Period', modifiers: ['primary'] } },
]
// Default keys for the desktop app only: the web app accepts few combinations and would reject them.
const PROFILES = ['desktop:macos', 'desktop:windows', 'desktop:linux']
let shortcutCatalog = { getSnapshot: () => [], subscribe: () => () => {} }
const useKeys = (id) => {
  const catalog = React.useSyncExternalStore(shortcutCatalog.subscribe, shortcutCatalog.getSnapshot)
  return (catalog ?? []).find(e => e.id === id)?.keys ?? []
}

const RECOMMENDED = /^(?:Recommended|推荐)\s*[:：]\s*/
/** The card's choices: which option is recommended (and why), and which one refuses (the last). */
function cardModel(item) {
  const options = item.options ?? []
  let rec = options.findIndex(o => RECOMMENDED.test(o.description ?? ''))
  const why = rec >= 0 ? options[rec].description : ''
  if (rec < 0) rec = 0
  return { options, rec, why, close: options.length - 1 }
}

const answered = new Set() // question ids already answered here
let lastCard // the newest open card, which the shortcuts act on
function answerCard(card, label) {
  if (!card || answered.has(card.item.id)) return
  answered.add(card.item.id); bump()
  Promise.resolve().then(() => card.pending.answer({ answers: [{ id: card.item.id, selected: [label] }] }))
    .catch(() => { answered.delete(card.item.id); bump() })
}
function runShortcut(key) {
  const card = lastCard && cards.get(lastCard) ? cards.get(lastCard) : undefined
  if (!card || answered.has(card.item.id)) return false
  const m = cardModel(card.item)
  const index = key === 'recommended' ? m.rec : key === 'close' ? m.close : key
  const option = m.options[index]
  if (!option) return false
  answerCard(card, option.label)
  return true
}

/** Symbols for named keys, so keycaps stay small. */
const KEY_SYMBOLS = { Enter: '↩', Return: '↩', Backspace: '⌫', Delete: '⌦', Escape: 'esc', Esc: 'esc', Tab: '⇥', Space: '␣', Shift: '⇧', Cmd: '⌘', Command: '⌘', Ctrl: '⌃', Control: '⌃', Alt: '⌥', Option: '⌥' }
function Keycaps({ keys }) {
  if (!keys?.length) return null
  return h('span', { className: 'dcu-keys', 'aria-hidden': true }, keys.map((k, i) => h('kbd', { key: i }, KEY_SYMBOLS[k] ?? k)))
}

function OptionButton({ option, primary, shortcutId, disabled, onClick }) {
  const keys = useKeys(shortcutId)
  return h('button', {
    type: 'button', className: `dcu-opt${primary ? ' primary' : ''}`, disabled,
    title: [option.description && !RECOMMENDED.test(option.description) ? option.description : '', keys.join('')].filter(Boolean).join(' · ') || undefined,
    onClick,
  }, h('span', null, option.label), h(Keycaps, { keys }))
}

function CardView({ pending, item, compact = false }) {
  const card = { pending, item }
  const busy = useStore(() => answered.has(item.id))
  const m = cardModel(item)
  const closeKeys = useKeys('computer-use.card.close')
  const why = m.why ? m.why : ''
  // The recommended answer leads; the rest keep their order.
  const order = [m.rec, ...m.options.map((_, i) => i).filter(i => i !== m.rec)]
  return h('div', { className: `dcu-ask${compact ? ' compact' : ''}`, 'data-dcu-card': item.id },
    h('button', {
      type: 'button', className: 'dcu-ask-close', disabled: busy, 'aria-label': m.options[m.close]?.label,
      title: `${m.options[m.close]?.label ?? ''}${closeKeys.length ? ` (${closeKeys.join('')})` : ''}`,
      onClick: () => answerCard(card, m.options[m.close].label),
    }, '×'),
    !compact && item.detail ? h('div', { className: 'dcu-ask-detail' }, item.detail) : null,
    h('div', { className: 'dcu-ask-title' }, item.question),
    why ? h('div', { className: 'dcu-ask-why' }, why) : null,
    h('div', { className: 'dcu-ask-actions' }, order.map(i => h(OptionButton, {
      key: m.options[i].label, option: m.options[i], primary: i === m.rec, disabled: busy,
      shortcutId: i === m.rec ? 'computer-use.card.recommended' : `computer-use.card.option${i + 1}`,
      onClick: () => answerCard(card, m.options[i].label),
    }))))
}

/** Composer takeover for our questions: the full card, or one line when the conversation shows it. */
function ComposerCard({ matched }) {
  const { pending, item } = matched
  const callId = CARD_ID.exec(item.id)?.[2]
  useEffect(() => {
    if (!callId) return undefined
    cards.set(callId, { pending, item }); lastCard = callId; bump()
    return () => { if (cards.get(callId)?.item === item) { cards.delete(callId); if (lastCard === callId) lastCard = [...cards.keys()].at(-1); bump() } }
  }, [callId, pending, item])
  const shownAbove = useStore(() => callId !== undefined && (inline.get(callId) ?? 0) > 0)
  // The card is in the conversation: the input area only points at it, so it is not shown twice.
  if (shownAbove) return h('div', { className: 'dcu-pointer' }, '↑ ', t().call.answerAbove)
  return h(CardView, { pending, item })
}

function resultText(block) {
  return (block?.content ?? []).filter(c => c?.type === 'text').map(c => c.text).join('\n')
}

/** The row of request_access / request_full_control in the conversation, with the card while it waits. */
function AccessCall(props) {
  const { callId, phase, block, toolName } = props
  const m = t().call
  const raw = phase === 'result' ? block?.call?.argsRaw : block?.argsRaw
  let args = {}
  try { args = JSON.parse(raw || '{}') } catch { /* still streaming */ }
  const card = useStore(() => cards.get(callId))
  useEffect(() => {
    if (phase === 'result') return undefined
    inline.set(callId, (inline.get(callId) ?? 0) + 1); bump()
    return () => { const n = (inline.get(callId) ?? 1) - 1; if (n > 0) inline.set(callId, n); else inline.delete(callId); bump() }
  }, [callId, phase])
  const names = [...(args.apps ?? []), ...(args.browser_control ? [] : [])]
  const title = toolName === 'request_full_control' ? m.full : names.length ? fill(m.accessFor, { apps: names.join(', ') }) : m.access
  let status = null
  if (phase === 'result') {
    const text = resultText(block)
    const yes = /granted|already held|already granted/i.test(text)
    const no = /did not allow|not allowed|declined|denied|cannot be granted/i.test(text)
    status = block.isError ? m.failed : yes && no ? m.partly : yes ? m.allowed : no ? m.denied : m.answered
  } else if (!card) {
    status = m.waiting
  }
  return h('div', { className: 'dcu-call', 'data-dcu-call': callId },
    h('div', { className: 'dcu-call-head' }, h(Icon, { size: 14, active: true }), h('strong', null, title),
      status ? h('span', { className: 'dcu-call-status' }, status) : null),
    card && phase !== 'result' ? h(CardView, card) : null)
}

exports.inject = ['slots']
exports.apply = function apply(ctx) {
  const style = document.createElement('style')
  style.dataset.plugin = 'dsh-computer-use'
  style.textContent = STYLES
  document.head.append(style)
  ctx.effect(() => () => { style.remove() }, 'dsh-computer-use: styles')
  void reportAppLocale()
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'dsh-computer-use', order: 61, label: () => t().nav,
  }, ComputerUseSection))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: 'dsh-computer-use',
  }, ({ size, active }) => h(Icon, { size: size ?? 16, active: active === true })))
  // Our questions take over the composer ahead of DSH's generic question card (lower priority runs first).
  ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer', priority: -2,
    select: ({ pendingInteraction: p }) => (p?.kind === 'question' && p.questions?.length === 1 && CARD_ID.test(p.questions[0].id ?? '')
      ? { pending: p, item: p.questions[0] } : null),
  }, ComposerCard))
  ctx.inject(['shortcuts'], (scope) => {
    shortcutCatalog = scope.shortcuts.catalog
    bump()
    for (const sc of SHORTCUTS) {
      const command = (defaults) => ({
        id: sc.id, label: () => t().call.shortcuts[sc.key === 'recommended' || sc.key === 'close' ? sc.key : `option${sc.key + 1}`],
        aliases: [], defaults, regions: ['page', 'editable', 'terminal'], modals: [],
        resolve: () => (lastCard && cards.has(lastCard) ? { status: 'handled', run: () => { runShortcut(sc.key) } } : { status: 'pass' }),
      })
      scope.effect(() => {
        // Try the default on every desktop platform, then on this Mac alone; if it is taken, register the command
        // unbound so the user can pick keys in settings.
        for (const profiles of [PROFILES, ['desktop:macos'], []]) {
          try {
            return scope.shortcuts.register(command(Object.fromEntries(profiles.map(p => [p, sc.binding]))))
          } catch (error) {
            if (profiles.length === 0) { console.warn(`dsh-computer-use: shortcut ${sc.id}:`, error); return () => {} }
          }
        }
        return () => {}
      }, `dsh-computer-use: shortcut ${sc.id}`)
    }
    scope.effect(() => () => { shortcutCatalog = { getSnapshot: () => [], subscribe: () => () => {} }; bump() }, 'dsh-computer-use: shortcut catalog')
  })
  for (const key of ['request_access', 'request_full_control']) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key }, AccessCall))
  }
}
return module.exports}});
