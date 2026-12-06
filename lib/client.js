window.__ModuleLoader__.load({id:"dsh-computer-use",factory:require=>{var module={exports:{}};var exports=module.exports;
// Settings → Computer Use: macOS permissions, apps you always allow (revoke), stop everything, and the
// recent action log. Written directly in the DSH client module format (no build step).
const React = require('react')
const { Button } = require('@deepseek-ai/dsh-client-ui-primitives')
const h = React.createElement
const { useEffect, useState, useCallback } = React

// ---- i18n: English by default, Simplified Chinese supported ----
// The language comes from the plugin setting ('en', 'zh-CN' or 'auto'); with 'auto' the page follows DSH's own
// interface language. The last value is cached so the navigation label is right before the page loads.
const LANGUAGE_KEY = 'dsh-computer-use.language'
let languageSetting = (() => { try { return localStorage.getItem(LANGUAGE_KEY) || 'en' } catch { return 'en' } })()
const uiLocale = () => (/^zh/i.test(document.documentElement.lang || navigator.language || '') ? 'zh-CN' : 'en')
const locale = () => (languageSetting === 'auto' ? uiLocale() : languageSetting === 'zh-CN' ? 'zh-CN' : 'en')
function setLanguageSetting(value) {
  languageSetting = value
  try { localStorage.setItem(LANGUAGE_KEY, value) } catch { /* private mode */ }
}

const MESSAGES = {
  en: {
    nav: 'Computer Use', title: 'Computer Use',
    intro: 'DeepSeek can see and operate apps on this Mac. Apps are allowed per conversation from a card in the chat; the ones you chose to always allow are listed here.',
    perms: 'macOS permissions', ax: 'Accessibility', axDesc: 'Needed to click, type and read controls.',
    sr: 'Screen Recording', srDesc: 'Needed for screenshots. Restart DeepSeek Harness after granting it.',
    granted: 'Allowed', missing: 'Not allowed', unknown: 'Unknown', openSettings: 'Open System Settings',
    always: 'Always allowed apps', none: 'No app is always allowed. Apps allowed for a single conversation are not listed.',
    revoke: 'Revoke', revokeAll: 'Revoke all',
    tiers: { full: 'Full control', click: 'Click and scroll only', read: 'View only', denied: 'Blocked' },
    now: 'Right now', idle: 'Not using your computer.', using: 'Using your computer', fullControl: 'Holding full-screen control',
    stop: 'Stop everything', stopDesc: 'Stops typing and clicks in progress, gives back full-screen control and brings DeepSeek Harness back.',
    safety: 'Safeguards', log: 'Recent actions', logEmpty: 'Nothing yet.', logDesc: 'Typed text and clipboard contents are never recorded, only their length.',
    on: 'On', off: 'Off', refresh: 'Refresh',
    rules: [
      ['Browsers', 'pages can be read; clicking, typing and opening addresses only on sites you approve, for one conversation'],
      ['Terminals and IDEs', 'click and scroll only — commands go through the shell tool'],
      ['Password fields', 'never typed into'],
      ['Links in native apps', 'never clicked'],
      ['System shortcuts, clipboard', 'asked for separately'],
      ['Locked screen', 'nothing is done'],
      ['Mail, chat, System Settings, finance apps', 'only while you are watching'],
      ['Text read in one app going into another', 'asked first (typing or pasting 40+ characters)'],
      ['A plan first', 'you approve the steps with the apps; sending, deleting, paying outside it asks again'],
      ['Very long runs, repeating without progress', 'paused until you say continue'],
      ['Saving and downloading', 'only to Downloads, Documents, Desktop; no installers or scripts'],
      ['AppleScript, other GUI automation tools, screen capture, clipboard reads from the shell', 'refused'],
    ],
    tools: {
      request_access: 'Ask for access',
      open_application: 'Open app',
      app_screenshot: 'Look at window',
      app_click: 'Click',
      app_type: 'Type',
      app_key: 'Press keys',
      app_scroll: 'Scroll',
      app_drag: 'Drag',
      app_zoom: 'Zoom',
      app_ax_find: 'Find control',
      app_menu: 'Menu',
      browser_read: 'Read page',
      browser_navigate: 'Open address',
      browser_tab: 'Switch tab',
      app_focus: 'Bring forward',
      app_list_windows: 'List windows',
      app_batch: 'Batch',
      app_release: 'Release',
      app_bring_to_current_space: 'Bring here',
      request_full_control: 'Ask for full control',
      release_full_control: 'Release full control',
      screenshot: 'Screenshot',
      left_click: 'Click',
      right_click: 'Right click',
      double_click: 'Double click',
      type: 'Type',
      key: 'Press keys',
      scroll: 'Scroll',
      left_click_drag: 'Drag',
      read_clipboard: 'Read clipboard',
      write_clipboard: 'Write clipboard',
      computer_batch: 'Batch',
      bash: 'Shell',
      'injection-detected': 'Possible injection',
      hand_over_to_user: 'Hand over to you',
      close_tabs: 'Close tabs',
      revoke: 'Revoke',
      'revoke-all': 'Revoke all',
      stop: 'Stop everything',
    },
    guards: {
      PASSWORD_FIELD: 'no typing into password fields',
      LINK_BLOCKED: 'no clicking links in native apps',
      SYSTEM_KEYS_BLOCKED: 'system shortcuts need permission',
      SCREEN_LOCKED: 'screen locked',
      TIER_BLOCKED: 'not allowed in this app',
      APP_NOT_GRANTED: 'app not allowed',
      APP_DENIED: 'app can never be controlled',
      CLIPBOARD_NOT_GRANTED: 'clipboard needs permission',
      ELEMENT_OTHER_APP: 'control of another app',
      WINDOW_OTHER_APP: 'window of another app',
      APP_BUSY: 'app busy',
      FULL_CONTROL_BUSY: 'full control busy',
      DESKTOP_OUTSIDE_COMPUTER_USE: 'no desktop control from the shell',
      ACTION_DECLINED: 'you declined this action',
      SITE_NOT_ALLOWED: 'site not approved',
      HANDED_OVER: 'paused while it is your turn',
      INJECTION_SUSPECTED: 'possible prompt injection; DeepSeek was told not to follow it',
      SUPERVISION_DECLINED: 'sensitive app needs you watching',
      ACTION_BUDGET: 'action limit reached; you stopped it',
      PLAN_REQUIRED: 'a plan comes first',
      LOOP_DETECTED: 'repeating without progress; you stopped it',
      AWAITING_USER: 'waiting for your answer first',
      SAVE_LOCATION_BLOCKED: 'no saving to start-up or system places',
      DOWNLOAD_BLOCKED: 'no downloading installers or executables',
    },
    blocked: 'Blocked: {reason}',
    browsers: 'Browsers', closeTabs: 'Close tabs when a task ends', closeTabsDesc: 'Closes the tabs DeepSeek opened for the task. Your own tabs are never closed.',
    language: 'Language', languageDesc: 'For the live view, confirmation cards and this page.',
    languages: { en: 'English', 'zh-CN': '简体中文 (Simplified Chinese)', auto: 'Follow the language I write in' },
    idleRelease: (m) => `Full-screen control is given back after ${m} min without use. Press Esc to take it back at any time.`,
    call: {
      access: 'Computer use access', accessFor: 'Computer use access: {apps}', full: 'Full-screen control',
      waiting: 'Waiting…', allowed: 'Allowed', denied: 'Not allowed', partly: 'Partly allowed', failed: 'Failed',
      answerAbove: 'Answer in the conversation above', answered: 'Answered',
      shortcuts: { recommended: 'Computer use: choose the recommended answer', option1: 'Computer use: choose answer 1', option2: 'Computer use: choose answer 2', option3: 'Computer use: choose answer 3', close: 'Computer use: close the card (deny)' },
    },
  },
  'zh-CN': {
    nav: '电脑操作', title: '电脑操作',
    intro: 'DeepSeek 可以查看并操作这台 Mac 上的应用。每个对话里会弹出卡片让你授权；你选择「始终允许」的应用列在这里。',
    perms: 'macOS 权限', ax: '辅助功能', axDesc: '点击、输入和读取控件需要它。',
    sr: '屏幕录制', srDesc: '截图需要它。授权后请重启 DeepSeek Harness。',
    granted: '已允许', missing: '未允许', unknown: '未知', openSettings: '打开系统设置',
    always: '始终允许的应用', none: '没有始终允许的应用。只在某个对话里允许的应用不会列在这里。',
    revoke: '撤销', revokeAll: '全部撤销',
    tiers: { full: '完全控制', click: '只能点击和滚动', read: '只能查看', denied: '禁止' },
    now: '当前状态', idle: '没有在使用你的电脑。', using: '正在使用你的电脑', fullControl: '正在全屏控制',
    stop: '全部停止', stopDesc: '立即停止正在进行的输入和点击，收回全屏控制，并让 DeepSeek Harness 回到前台。',
    safety: '安全规则', log: '最近的操作', logEmpty: '还没有记录。', logDesc: '输入的文字和剪贴板内容不会被记录，只记录长度。',
    on: '开', off: '关', refresh: '刷新',
    rules: [
      ['浏览器', '可以读取网页；点击、输入和打开网址仅限你批准的网站，且只在当前对话中有效'],
      ['终端和 IDE', '只能点击和滚动——命令请用 shell 工具'],
      ['密码输入框', '永远不会输入'],
      ['原生应用里的链接', '永远不会点击'],
      ['系统快捷键、剪贴板', '需要单独授权'],
      ['屏幕锁定时', '不做任何操作'],
      ['邮件、聊天、系统设置、理财应用', '你在旁边看着时才操作'],
      ['把一个应用里读到的内容放进另一个应用', '先问你（输入或粘贴 40 字以上）'],
      ['先给计划', '你和应用一起批准计划；计划外的发送、删除、付款等会再问你'],
      ['操作次数过多、反复操作没有进展', '暂停，等你确认后才继续'],
      ['保存与下载', '只存到下载、文稿、桌面；不下载安装包和脚本'],
      ['命令行里的 AppleScript、其他界面自动化工具、截屏、读剪贴板', '一律拒绝'],
    ],
    tools: {
      request_access: '申请访问',
      open_application: '打开应用',
      app_screenshot: '查看窗口',
      app_click: '点击',
      app_type: '输入',
      app_key: '按键',
      app_scroll: '滚动',
      app_drag: '拖动',
      app_zoom: '放大查看',
      app_ax_find: '查找控件',
      app_menu: '菜单',
      browser_read: '读取网页',
      browser_navigate: '打开网址',
      browser_tab: '切换标签页',
      app_focus: '切换到前台',
      app_list_windows: '列出窗口',
      app_batch: '连续操作',
      app_release: '结束操作',
      app_bring_to_current_space: '移到当前桌面',
      request_full_control: '申请全屏控制',
      release_full_control: '归还全屏控制',
      screenshot: '截取屏幕',
      left_click: '点击',
      right_click: '右键',
      double_click: '双击',
      type: '输入',
      key: '按键',
      scroll: '滚动',
      left_click_drag: '拖动',
      read_clipboard: '读取剪贴板',
      write_clipboard: '写入剪贴板',
      computer_batch: '连续操作',
      bash: '命令行',
      'injection-detected': '疑似注入',
      hand_over_to_user: '交给你操作',
      close_tabs: '关闭标签页',
      revoke: '撤销授权',
      'revoke-all': '撤销全部授权',
      stop: '全部停止',
    },
    guards: {
      PASSWORD_FIELD: '不向密码框输入',
      LINK_BLOCKED: '不点击原生应用里的链接',
      SYSTEM_KEYS_BLOCKED: '系统快捷键需要单独授权',
      SCREEN_LOCKED: '屏幕已锁定',
      TIER_BLOCKED: '该应用不允许这种操作',
      APP_NOT_GRANTED: '应用未授权',
      APP_DENIED: '该应用禁止被控制',
      CLIPBOARD_NOT_GRANTED: '剪贴板需要单独授权',
      ELEMENT_OTHER_APP: '控件属于其他应用',
      WINDOW_OTHER_APP: '窗口属于其他应用',
      APP_BUSY: '应用正被其他对话使用',
      FULL_CONTROL_BUSY: '其他对话正在全屏控制',
      DESKTOP_OUTSIDE_COMPUTER_USE: '不允许用命令行绕过电脑操作权限',
      ACTION_DECLINED: '你拒绝了这个操作',
      SITE_NOT_ALLOWED: '网站不在批准范围内',
      HANDED_OVER: '轮到你操作时 DeepSeek 不会动',
      INJECTION_SUSPECTED: '发现疑似注入内容，已提醒 DeepSeek 不要照做',
      SUPERVISION_DECLINED: '敏感应用需要你在旁边看着',
      ACTION_BUDGET: '操作次数到上限，你选择了停止',
      PLAN_REQUIRED: '先给出计划再申请权限',
      LOOP_DETECTED: '重复操作没有进展，你选择了停止',
      AWAITING_USER: '先等你回答确认',
      SAVE_LOCATION_BLOCKED: '不保存到自动运行或系统位置',
      DOWNLOAD_BLOCKED: '不下载安装包和可执行文件',
    },
    blocked: '已拦截：{reason}',
    browsers: '浏览器', closeTabs: '任务结束后关闭标签页', closeTabsDesc: '关闭 DeepSeek 为任务打开的标签页；你自己的标签页不会被关闭。',
    language: '语言', languageDesc: '用于实时视图、确认卡片和本页面。',
    languages: { en: 'English（英语）', 'zh-CN': '简体中文', auto: '跟随我使用的语言' },
    idleRelease: (m) => `全屏控制在 ${m} 分钟没有使用后自动收回；随时按 Esc 也能收回。`,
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
const toolName = (name) => t().tools[name] ?? name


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
.dcu { display: flex; flex-direction: column; gap: 28px; padding-bottom: 32px; }
.dcu h2 { font-size: 13px; font-weight: 600; margin: 0 0 10px; color: var(--dsw-alias-text-primary, inherit); }
.dcu p.dcu-intro, .dcu .dcu-desc { font-size: 12.5px; color: var(--dsw-alias-text-secondary, #8a8f98); margin: 0; line-height: 1.5; }
.dcu-card { border: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.22)); border-radius: 10px; overflow: hidden; }
.dcu-row { display: flex; align-items: center; gap: 12px; padding: 12px 14px; }
.dcu-row + .dcu-row { border-top: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.16)); }
.dcu-row-main { flex: 1; min-width: 0; }
.dcu-row-title { font-size: 13px; font-weight: 500; }
.dcu-row-sub { font-size: 12px; color: var(--dsw-alias-text-secondary, #8a8f98); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dcu-badge { font-size: 11.5px; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
.dcu-ok { background: rgba(52,199,89,.14); color: #2fa84f; }
.dcu-bad { background: rgba(255,149,0,.16); color: #d9822b; }
.dcu-tier-full { background: rgba(77,107,254,.14); color: #4d6bfe; }
.dcu-tier-click { background: rgba(175,82,222,.14); color: #9b51e0; }
.dcu-tier-read, .dcu-tier-denied { background: rgba(127,127,127,.16); color: #8a8f98; }
.dcu-dot { width: 8px; height: 8px; border-radius: 4px; background: #8a8f98; flex: none; }
.dcu-dot.on { background: #4d6bfe; box-shadow: 0 0 0 4px rgba(77,107,254,.18); }
.dcu-rules { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; font-size: 12.5px; padding: 12px 14px; }
.dcu-rules span:nth-child(odd) { font-weight: 500; }
.dcu-rules span:nth-child(even) { color: var(--dsw-alias-text-secondary, #8a8f98); }
.dcu-log { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; max-height: 280px; overflow: auto; }
.dcu-log-row { display: grid; grid-template-columns: 64px 170px 1fr 18px; gap: 10px; padding: 6px 14px; align-items: baseline; }
.dcu-log-row + .dcu-log-row { border-top: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.12)); }
.dcu-log-time, .dcu-log-detail { color: var(--dsw-alias-text-secondary, #8a8f98); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dcu-err { color: #e5484d; }
.dcu-guard { color: #d9822b; }
.dcu-log-row.guard { background: rgba(255,149,0,.06); }
.dcu-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.dcu-error { color: #e5484d; font-size: 12.5px; }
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
.dcu-select { font: inherit; font-size: 12.5px; padding: 4px 8px; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.3)); background: transparent; color: inherit; }
`

function Badge({ ok, text, cls }) {
  return h('span', { className: `dcu-badge ${cls || (ok ? 'dcu-ok' : 'dcu-bad')}` }, text)
}

function Row({ title, sub, children }) {
  return h('div', { className: 'dcu-row' },
    h('div', { className: 'dcu-row-main' }, h('div', { className: 'dcu-row-title' }, title), sub ? h('div', { className: 'dcu-row-sub', title: sub }, sub) : null),
    children)
}

function ComputerUseSection() {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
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

  if (!state) return h('div', { className: 'dcu' }, error ? h('div', { className: 'dcu-error' }, error) : h('p', { className: 'dcu-intro' }, '…'))

  const perm = (v) => v === true ? h(Badge, { ok: true, text: s.granted }) : v === false ? h(Badge, { ok: false, text: s.missing }) : h(Badge, { cls: 'dcu-tier-read', text: s.unknown })
  const live = state.active.live
  const full = state.active.fullControl.length > 0
  const time = (iso) => { const d = new Date(iso); return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }

  return h('div', { className: 'dcu' },
    h('p', { className: 'dcu-intro' }, s.intro),
    error ? h('div', { className: 'dcu-error' }, error) : null,

    h('section', null,
      h('h2', null, s.now),
      h('div', { className: 'dcu-card' },
        h('div', { className: 'dcu-row' },
          h('span', { className: `dcu-dot${live || full ? ' on' : ''}` }),
          h('div', { className: 'dcu-row-main' },
            h('div', { className: 'dcu-row-title' }, live || full ? (full ? s.fullControl : s.using) : s.idle),
            h('div', { className: 'dcu-row-sub' }, s.stopDesc)),
          h(Button, { variant: 'outline', disabled: busy || !(live || full), onClick: () => act('stop') }, s.stop)))),

    h('section', null,
      h('h2', null, s.browsers),
      h('div', { className: 'dcu-card' },
        h(Row, { title: s.closeTabs, sub: s.closeTabsDesc },
          h('select', {
            className: 'dcu-select', value: state.closeTabs ? 'on' : 'off', disabled: busy,
            onChange: (ev) => { void act('close-tabs', { enabled: ev.target.value === 'on' }) },
          }, h('option', { key: 'off', value: 'off' }, s.off), h('option', { key: 'on', value: 'on' }, s.on))))),

    h('section', null,
      h('h2', null, s.language),
      h('div', { className: 'dcu-card' },
        h(Row, { title: s.language, sub: s.languageDesc },
          h('select', {
            className: 'dcu-select', value: state.language || 'en', disabled: busy,
            onChange: (ev) => { setLanguageSetting(ev.target.value); void act('language', { language: ev.target.value }) },
          }, ...['en', 'zh-CN', 'auto'].map(v => h('option', { key: v, value: v }, s.languages[v])))))),

    h('section', null,
      h('h2', null, s.perms),
      h('div', { className: 'dcu-card' },
        h(Row, { title: s.ax, sub: s.axDesc }, perm(state.permissions.accessibility),
          state.permissions.accessibility === false ? h(Button, { variant: 'outline', onClick: () => act('permissions', { open: 'accessibility' }) }, s.openSettings) : null),
        h(Row, { title: s.sr, sub: s.srDesc }, perm(state.permissions.screenRecording),
          state.permissions.screenRecording === false ? h(Button, { variant: 'outline', onClick: () => act('permissions', { open: 'screen' }) }, s.openSettings) : null))),

    h('section', null,
      h('div', { className: 'dcu-head' }, h('h2', null, s.always),
        state.always.length > 1 ? h(Button, { variant: 'outline', disabled: busy, onClick: () => act('revoke-all') }, s.revokeAll) : null),
      state.always.length === 0
        ? h('p', { className: 'dcu-desc' }, s.none)
        : h('div', { className: 'dcu-card' }, state.always.map(app => h(Row, { key: app.key, title: app.name, sub: app.bundleId || app.path },
          h(Badge, { cls: `dcu-tier-${app.tier}`, text: s.tiers[app.tier] || app.tier }),
          h(Button, { variant: 'outline', disabled: busy, onClick: () => act('revoke', { key: app.key }) }, s.revoke))))),

    h('section', null,
      h('h2', null, s.safety),
      h('div', { className: 'dcu-card' },
        h('div', { className: 'dcu-rules' }, ...s.rules.flatMap(([a, b]) => [h('span', { key: a }, a), h('span', { key: `${a}-d` }, b)])),
        h('div', { className: 'dcu-row' }, h('div', { className: 'dcu-row-sub', style: { whiteSpace: 'normal' } }, s.idleRelease(state.config.fullControlIdleMinutes))))),

    h('section', null,
      h('div', { className: 'dcu-head' }, h('h2', null, s.log), h(Button, { variant: 'outline', onClick: load }, s.refresh)),
      h('p', { className: 'dcu-desc', style: { marginBottom: 10 } }, s.logDesc),
      state.audit.length === 0
        ? h('p', { className: 'dcu-desc' }, s.logEmpty)
        : h('div', { className: 'dcu-card dcu-log' }, state.audit.map((e, i) => {
          const guard = !e.ok && s.guards[e.code]
          return h('div', { key: i, className: `dcu-log-row${guard ? ' guard' : ''}` },
            h('span', { className: 'dcu-log-time' }, time(e.t)),
            h('span', null, toolName(e.tool) + (e.app ? ` · ${e.app}` : '')),
            h('span', { className: `dcu-log-detail${guard ? ' dcu-guard' : ''}`, title: JSON.stringify(e.args || {}) },
              e.ok ? summarize(e) : guard ? fill(s.blocked, { reason: guard }) : (e.code || 'error')),
            h('span', { className: e.ok ? '' : guard ? 'dcu-guard' : 'dcu-err' }, e.ok ? '✓' : guard ? '🛡' : '✕'))
        }))))
}

function summarize(e) {
  const a = e.args || {}
  if (a.keys) return a.keys
  if (a.text) return a.text
  if (a.path) return Array.isArray(a.path) ? a.path.join(' → ') : String(a.path)
  if (a.coordinate) return `[${a.coordinate.join(', ')}]`
  if (a.element) return a.element
  if (a.apps) return a.apps.join(', ')
  return e.ms !== undefined ? `${e.ms} ms` : ''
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
