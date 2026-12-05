// Live view: while the agent operates the computer, DeepSeek Harness steps aside and a compact floating
// chat panel (drawn by cu-helper) shows the conversation's live steps, the latest reply, a steer box and
// Stop / Expand buttons. The user watches the real desktop; a ghost cursor marks where background
// input lands. When the turn ends, or the user presses Expand, DeepSeek Harness comes back.
import { randomUUID } from 'node:crypto'
import { detectLocale, LOCALES, resolveLocale, t as translate, translator } from './i18n.js'

/** What the panel shows of a card's text; longer cards open in DSH. Matches the panel's line limit. */
const PANEL_TEXT_MAX = 600
const PANEL_LINES_MAX = 12

export const HOST_BUNDLE_ID = 'com.deepseek.dsh'
const MAX_STEPS = 6
const MAX_SESSIONS = 64

/** Button titles in the narrow panel: long answers get a short form (the answer itself is unchanged). */
const buttonTitle = (label) => {
  for (const loc of Object.keys(LOCALES)) {
    if (label === translate(loc, 'cards.impact.session')) return translate(loc, 'cards.impact.sessionShort')
    if (label === translate(loc, 'cards.access.allow')) return translate(loc, 'cards.access.allowShort')
  }
  const text = String(label ?? '')
  return text.length > 20 ? `${text.slice(0, 19)}…` : text
}

function parseArgs(raw) {
  try { return typeof raw === 'string' ? JSON.parse(raw) : raw ?? {} } catch { return {} }
}

function clip(text, n = 36) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** Short, human label for a tool call in the panel's step list. */
export function describeStep(name, rawArgs, locale = 'en', elementName = () => undefined) {
  const a = parseArgs(rawArgs)
  const tr = translator(locale)
  const app = a.app ?? ''
  const step = (key, vars) => tr(`steps.${key}`, vars).replace(/\s+/g, ' ').trim()
  const named = a.element ? elementName(a.element) : undefined
  switch (name) {
    case 'request_access': {
      const n = (a.plan ?? []).length
      const plan = n ? tr('steps.planSuffix', { n }) : ''
      if (!(a.apps ?? []).length) return `${step('updatePlan')}${plan}`
      return `${step('requestAccess', { apps: tr.list(a.apps) })}${plan}`
    }
    case 'request_full_control': return step('requestFull')
    case 'release_full_control': return step('releaseFull')
    case 'open_application': return step('open', { app })
    case 'app_screenshot': return step('look', { app })
    case 'screenshot': return step('screenshot')
    case 'app_click': return named ? step('clickNamed', { name: clip(named, 20) }) : step('clickIn', { app })
    case 'left_click': case 'double_click': case 'triple_click': case 'right_click': case 'middle_click': return step('clickScreen')
    case 'app_type': case 'type': return step('type', { text: clip(a.text, 24) })
    case 'app_key': case 'key': return step('key', { keys: a.keys ?? a.text })
    case 'app_scroll': case 'scroll': return step('scroll', { app })
    case 'app_drag': case 'left_click_drag': return step('drag', { app })
    case 'app_menu': return step('menu', { path: (a.path ?? []).join(' → ') || tr('steps.menuBar') })
    case 'app_zoom': case 'zoom': return step('zoom', { app })
    case 'app_ax_find': {
      if (a.query) return step('findQuery', { query: clip(a.query, 20) })
      const role = tr(`roles.${String(a.role ?? '').replace(/^AX/, '').toLowerCase()}`)
      return role && !role.startsWith('roles.') ? step('findRole', { role }) : step('findAny')
    }
    case 'browser_read': return step('browserRead', { app })
    case 'browser_navigate': {
      let where = a.url ?? ''
      try { where = new URL(/^[a-z]+:\/\//i.test(where) ? where : `https://${where}`).hostname } catch { /* keep as given */ }
      return step('browserNavigate', { url: clip(where, 30) })
    }
    case 'browser_tab': return step('browserTab', { n: a.tab ?? '' })
    case 'app_batch': case 'computer_batch': return step('batch', { n: (a.actions ?? []).length })
    case 'wait': return step('wait', { n: a.duration ?? 1 })
    case '__injection': return step('injection', { snippet: clip(a.snippet, 24) })
    case 'hand_over_to_user': return step('handOver', { text: clip(a.instructions, 24) })
    case 'app_focus': return step('focus', { app })
    case 'app_list_windows': return step('listWindows', { app })
    case 'app_bring_to_current_space': return step('bringHere', { app })
    case 'app_release': return step('release', { app })
    case 'list_apps': return step('listApps')
    case 'list_granted_applications': return step('listGranted')
    case 'check_permissions': return step('checkPermissions')
    case 'switch_display': return step('switchDisplay', { display: a.display })
    case 'cursor_position': return step('cursor')
    case 'read_clipboard': return step('readClipboard')
    case 'write_clipboard': return step('writeClipboard')
    case 'skill': return step('skill', { name: a.name ?? '' })
    case 'todo_write': case 'todowrite': return step('todo')
    case 'read': return step('read', { file: String(a.path ?? a.file_path ?? '').split('/').pop() })
    case 'web_search': case 'websearch': return step('search', { query: clip(a.query, 20) })
    default: {
      const cmd = a.command ?? a.cmd
      if (cmd) return `$ ${clip(String(cmd).split('\n')[0], 30)}`
      const file = a.path ?? a.file_path
      return file ? `${name} ${String(file).split('/').pop()}` : String(name ?? 'tool')
    }
  }
}

/** Safeguard codes that stop an action; the reason shown to the user is in the locale files. */
export const SAFEGUARDS = Object.fromEntries(Object.keys(LOCALES.en.safeguards).map(code => [code, code]))
export const safeguardText = (locale, code) => translate(locale, `safeguards.${code}`)

export function safeguardOf(text) {
  const m = /\[([A-Z_]+)\]/.exec(String(text ?? ''))
  return m && SAFEGUARDS[m[1]] ? m[1] : undefined
}


const MOD = { cmd: '⌘', command: '⌘', super: '⌘', meta: '⌘', ctrl: '⌃', control: '⌃', alt: '⌥', option: '⌥', opt: '⌥', shift: '⇧', fn: 'fn' }
const KEY = {
  return: '↩', enter: '↩', tab: '⇥', escape: '⎋', esc: '⎋', delete: '⌫', backspace: '⌫', forward_delete: '⌦', forwarddelete: '⌦',
  left: '←', right: '→', up: '↑', down: '↓', space: 'Space', home: '↖', end: '↘', pageup: '⇞', page_up: '⇞', pagedown: '⇟', page_down: '⇟',
}

/** "cmd+shift+t Return" → "⌘⇧T ↩" */
export function keycaps(combo) {
  return String(combo ?? '').split(' ').filter(Boolean).map(c => {
    const parts = c.split('+').filter(Boolean)
    const key = parts.pop() ?? ''
    const k = KEY[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1))
    return parts.map(m => MOD[m.toLowerCase()] ?? m).join('') + k
  }).join(' ')
}

/** Whether a combo is a command shortcut (no text cursor involved) rather than editing keys. */
export function isShortcut(combo) {
  return String(combo ?? '').split(' ').some(c => /(^|\+)(cmd|command|super|meta|ctrl|control|alt|option|opt)\+/i.test(c))
}

/** Folds the session event feed into what the panel shows. */
export class SessionFeed {
  constructor() { this.sessions = new Map() }

  get(id) { return this.sessions.get(id) }

  touch(id) {
    let s = this.sessions.get(id)
    if (!s) {
      s = { title: '', detected: undefined, steps: [], reply: '', running: false, approvals: 0, questions: new Set(), step: 0 }
      this.sessions.set(id, s)
      if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value)
    }
    return s
  }

  /** @returns {string|undefined} what changed: 'turn-end' | 'update' */
  apply(id, event) {
    if (!id || !event || typeof event.type !== 'string') return undefined
    const d = event.data ?? {}
    const s = this.touch(id)
    switch (event.type) {
      case 'session/title': if (d.title) s.title = String(d.title); return 'update'
      case 'user/message': {
        // Only what the person typed counts for the 'auto' language; DSH also injects context as user messages.
        if (d.source?.kind !== 'user') return undefined
        const text = (d.content ?? []).filter(p => p.type === 'text').map(p => p.text).join(' ')
        if (text) s.detected = detectLocale(text)
        return undefined
      }
      case 'turn/start': Object.assign(s, { running: true, steps: [], reply: '', step: 0 }); return 'update'
      case 'step/start': s.step = Number(d.step) || s.step + 1; return 'update'
      case 'assistant/message': {
        const text = (d.message?.content ?? []).filter(p => p.type === 'text').map(p => p.text).join('\n').trim()
        if (text) s.reply = text.length > 600 ? `${text.slice(0, 599)}…` : text
        return 'update'
      }
      case 'tool/call': {
        s.steps.push({ id: String(d.callId), name: d.name, args: d.arguments, status: 'running' })
        if (s.steps.length > 40) s.steps.splice(0, s.steps.length - 40)
        if (/ask_user|user_question|question/i.test(String(d.name))) s.questions.add(String(d.callId))
        return 'update'
      }
      case 'tool/result': {
        const callId = String(d.message?.toolCallId ?? d.callId ?? '')
        const step = s.steps.find(x => x.id === callId) ?? [...s.steps].reverse().find(x => x.status === 'running')
        if (step) {
          const text = (d.message?.content ?? []).filter(p => p.type === 'text').map(p => p.text).join(' ')
          const guard = d.message?.isError ? safeguardOf(text) : undefined
          step.status = guard ? 'blocked' : d.message?.isError ? 'error' : 'done'
          if (guard) step.guard = guard
        }
        s.questions.delete(callId)
        return 'update'
      }
      case 'approval/asked': s.approvals++; return 'update'
      case 'approval/decided': s.approvals = Math.max(0, s.approvals - 1); return 'update'
      case 'turn/end':
        s.running = false
        for (const x of s.steps) if (x.status === 'running') x.status = 'done'
        return 'turn-end'
      default: return undefined
    }
  }

  needsInput(id) {
    const s = this.sessions.get(id)
    return Boolean(s && (s.approvals > 0 || s.questions.size > 0))
  }
}

export class LiveView {
  /**
   * @param {{ ctx: any, helper: any, grants: any, config: any, log: any }} options
   */
  constructor({ ctx, helper, grants, config, log, language = () => config.language }) {
    this.ctx = ctx
    /** The language setting ('en', 'zh-CN' or 'auto'), read each time so a change applies at once. */
    this.language = language
    this.helper = helper
    this.grants = grants
    this.config = config
    this.log = log
    this.feed = new SessionFeed()
    /** @type {undefined | { sessionId: string, raised: Set<string>, asking: number, hidden: boolean }} */
    this.active = undefined
    this.timer = undefined
    /** Sessions whose user pressed Expand: stay out of the way until their turn ends. */
    this.dismissed = new Set()
    /** Accessibility element ids → their visible names, so steps read “Click "Save"”, not “e19”. */
    this.elementNames = new Map()
  }

  nameElements(elements) {
    for (const e of elements ?? []) {
      const name = e.title ?? e.description ?? e.placeholder ?? e.value
      if (name) this.elementNames.set(e.id, String(name))
    }
    if (this.elementNames.size > 2000) this.elementNames = new Map([...this.elementNames].slice(-1000))
  }

  get enabled() { return this.config.liveView !== false }

  onSessionEvent(session, event) {
    const id = String(session?.id ?? '')
    const change = this.feed.apply(id, event)
    if (!change) return
    this.touch(id)
    if (change === 'turn-end') {
      this.dismissed.delete(id)
      if (this.active?.sessionId === id) void this.exit('done')
      return
    }
    if (this.active?.sessionId !== id) return
    // Something outside computer use (a tool approval, a question) needs the user: show DSH for it.
    const needs = this.feed.needsInput(id)
    if (needs && this.active.hidden) void this.setHostVisible(true)
    else if (!needs && !this.active.hidden && this.active.asking === 0) void this.setHostVisible(false)
    this.schedule()
  }

  /** The agent is about to act on the computer in this session. */
  async enter(sessionId) {
    if (!this.enabled || this.dismissed.has(sessionId)) return
    if (this.active?.sessionId === sessionId) return
    if (this.active) await this.exit('switched')
    // Were you looking at DSH when the agent started? Then you're watching: morph, toast, and the app being
    // operated is brought forward. If you were busy in another app, stay quiet and never steal focus.
    const front = await this.helper.request('frontmost').catch(() => ({}))
    const watching = front.bundleId === HOST_BUNDLE_ID
    this.active = { sessionId, raised: new Set(), asking: 0, hidden: true, watching, lastActivity: Date.now() }
    this.log.info?.(`computer-use: live view for ${sessionId}${watching ? '' : ' (quiet: you were in another app)'}`)
    this.startWatchdog()
    const state = this.state()
    // DSH's window morphs into the floating card; the edge glow and the start toast come in with it.
    await this.helper.request('liveEnter', { ...state, bundleId: HOST_BUNDLE_ID, quiet: !watching, toast: translate(this.locale(sessionId), 'live.working') },
      { timeoutMs: 8000 }).catch(error => this.log.debug?.(`computer-use: live enter: ${error.message}`))
  }

  /** Something happened in the active conversation. */
  touch(sessionId) { if (this.active?.sessionId === sessionId) this.active.lastActivity = Date.now() }

  /** A turn that never reports its end (crash, lost host connection) must not leave DSH hidden. */
  startWatchdog() {
    clearInterval(this.watchdog)
    this.watchdog = setInterval(() => {
      const a = this.active
      if (!a) { clearInterval(this.watchdog); this.watchdog = undefined; return }
      if (a.asking === 0 && !a.takeover && Date.now() - a.lastActivity > this.config.liveIdleMs) void this.exit('idle')
    }, Math.min(15_000, Math.max(50, this.config.liveIdleMs / 2)))
    this.watchdog.unref?.()
  }

  /** The agent looks at a window: a band of light sweeps over it. */
  async observe(sessionId, frame) {
    if (!this.config.ghostCursor || this.active?.sessionId !== sessionId || !frame) return
    await this.helper.request('effect', { kind: 'sweep', frame }).catch(() => {})
  }

  get watching() { return Boolean(this.active) }

  /** Bring the app — or the exact window — being operated forward once per turn, so the user can watch it. */
  async raise(sessionId, app, windowId) {
    if (!this.config.raiseTarget || this.active?.sessionId !== sessionId || !this.active.watching || !app?.pid) return
    const key = `${app.bundleId ?? app.name}#${windowId ?? 'app'}`
    if (this.active.raised.has(key)) return
    this.active.raised.add(key)
    if (windowId === undefined) await this.helper.request('focusApp', { pid: app.pid }).catch(() => {})
    else await this.helper.request('raiseWindow', { pid: app.pid, windowId }).catch(() => {})
  }

  /** Show a key combination as keycaps (⌘N) at the bottom of the screen. */
  async keys(sessionId, combo) {
    if (!this.isWatching(sessionId)) return
    await this.helper.request('effect', { kind: 'keys', text: keycaps(combo) }).catch(() => {})
  }

  /** Text that looks like a prompt injection was read: mark it in the card and show a pill. */
  async injection(sessionId, { app, snippet }) {
    const s = this.feed.touch(sessionId)
    s.steps.push({ id: `inj-${Date.now()}`, name: '__injection', args: { app, snippet }, status: 'blocked', guard: 'INJECTION_SUSPECTED' })
    if (!this.isWatching(sessionId)) return
    const text = translate(this.locale(sessionId), 'live.injectionPill', { app })
    await this.helper.request('effect', { kind: 'warn', text }).catch(() => {})
    this.schedule()
  }

  /** A safeguard stopped an action: say so on screen. */
  async blocked(sessionId, code) {
    if (!this.isWatching(sessionId) || !SAFEGUARDS[code]) return
    const locale = this.locale(sessionId)
    const text = translate(locale, 'live.blockedPill', { reason: safeguardText(locale, code) })
    await this.helper.request('effect', { kind: 'blocked', text }).catch(() => {})
    this.schedule()
  }

  /** Whether this conversation currently has the floating card. */
  isActive(sessionId) { return this.active?.sessionId === sessionId }

  /** The user started this from DSH and has the live view in front of them. */
  isWatchingUser(sessionId) { return this.active?.sessionId === sessionId && Boolean(this.active.watching) }

  /**
   * Hand a step to the user in the card: "Your turn in Safari — <what to do>", with Done / Stop.
   * @returns {Promise<'done'|'cancel'>}
   */
  takeover(sessionId, { app, instructions, signal }) {
    if (!this.isActive(sessionId)) return Promise.resolve('unavailable')
    return new Promise((resolve) => {
      const finish = (answer) => {
        if (!this.active?.takeover) return
        this.active.takeover = undefined
        signal?.removeEventListener('abort', onAbort)
        this.schedule()
        resolve(answer)
      }
      const onAbort = () => finish('cancel')
      signal?.addEventListener('abort', onAbort, { once: true })
      this.active.takeover = { app, instructions, finish }
      this.active.lastActivity = Date.now()
      void this.render()
    })
  }

  isWatching(sessionId) { return this.config.ghostCursor !== false && this.active?.sessionId === sessionId }

  /** Animate the ghost cursor to a global point before input goes out there. */
  async point(sessionId, point, kind, text, frame) {
    if (!this.config.ghostCursor || this.active?.sessionId !== sessionId) return
    // Click targets get a highlight: the element's own frame when known, else whatever control is under the point.
    await this.helper.request('ghost', { x: point.x, y: point.y, kind, text, ...(frame ? { frame } : { hitTest: kind === 'click' }) }).catch(() => {})
  }

  /**
   * While one of our cards is open. The card's services (see askContext) decide where it shows: a simple
   * choice in the panel, anything else in DSH, which comes forward for it.
   */
  async aroundAsk(sessionId, ask) {
    const mine = this.active?.sessionId === sessionId
    if (mine) this.active.asking++
    try { return await ask() } finally {
      if (mine && this.active?.sessionId === sessionId) {
        this.active.asking--
        if (this.active.asking === 0) await this.setHostVisible(false)
      }
    }
  }

  /**
   * The services our cards use, for one conversation: questions with a single choice of up to three answers
   * also appear in the panel, so the user can answer without switching to DSH; whichever answer comes first
   * wins and the other card is withdrawn. Anything else brings DSH forward.
   */
  askContext(sessionId, ctx) {
    const live = this
    const showHost = async () => { if (live.isActive(sessionId) && live.active.hidden) await live.setHostVisible(true) }
    return {
      get(name) {
        const real = ctx.get?.(name)
        if (name === 'approval' && real?.request) {
          return {
            request: async (req) => { await showHost(); return real.request(req) },
            /**
             * DSH's approval card (allow once / reject), and the same choice in the panel with the full text
             * and every option. A panel answer comes back as { label }; DSH's as its outcome.
             */
            requestWithPanel: async (req, { title, text = '', options }) => {
              const fits = options.length >= 2 && options.length <= 3 && text.length <= PANEL_TEXT_MAX && text.split('\n').length <= PANEL_LINES_MAX
              if (!fits || live.config.askInPanel === false || !live.isActive(sessionId) || live.active.takeover || live.active.choice) {
                await showHost()
                return real.request(req)
              }
              return live.race(sessionId, (signal) => real.request({ ...req, signal }), { title, text, options, signal: req.signal })
            },
          }
        }
        if (name !== 'userQuestions' || !real?.ask) return real
        return {
          ask: async (req) => {
            const q = req.questions?.length === 1 ? req.questions[0] : undefined
            // Text the panel would cut short goes to DSH instead: the user must see all of what is approved.
            const detail = String(q?.detail ?? '')
            const fits = q && !q.multiSelect && (q.options?.length ?? 0) >= 2 && q.options.length <= 3 &&
              detail.length <= PANEL_TEXT_MAX && detail.split('\n').length <= PANEL_LINES_MAX
            if (!fits || live.config.askInPanel === false || !live.isActive(sessionId) || live.active.takeover || live.active.choice) {
              await showHost()
              return real.ask(req)
            }
            const r = await live.race(sessionId, (signal) => real.ask({ ...req, signal }), { title: q.question, text: q.detail ?? '', options: q.options.map(o => o.label), signal: req.signal })
            return r?.label !== undefined ? { answers: [{ id: q.id, selected: [r.label] }] } : r
          },
        }
      },
    }
  }

  /**
   * The same decision in DSH (`inDsh`, given a signal that withdraws it) and in the panel; the first answer
   * wins and the other is withdrawn.
   * @returns {Promise<any>} `{ label }` when answered in the panel, else what DSH returned
   */
  async race(sessionId, inDsh, { title, text, options, signal: outer }) {
    const withdraw = new AbortController()
    const signal = outer ? AbortSignal.any([outer, withdraw.signal]) : withdraw.signal
    const dsh = inDsh(signal)
    const panel = this.choose(sessionId, { title, text, options, signal })
    const first = await Promise.race([dsh.then(r => ({ r }), e => ({ e })), panel.then(label => ({ label }))])
    if (first.label !== undefined && first.label !== 'unavailable') {
      withdraw.abort()
      dsh.catch(() => {})
      return { label: first.label }
    }
    this.cancelChoice()
    if (first.e) throw first.e
    if (first.r !== undefined) return first.r
    return dsh
  }

  /** Show a choice in the panel. @returns {Promise<string>} the label picked, or 'unavailable' */
  choose(sessionId, { title, text, options, signal }) {
    if (!this.isActive(sessionId)) return Promise.resolve('unavailable')
    return new Promise((resolve) => {
      const finish = (label) => {
        if (this.active?.choice?.finish !== finish) return
        this.active.choice = undefined
        signal?.removeEventListener('abort', onAbort)
        this.schedule()
        resolve(label)
      }
      const onAbort = () => finish('unavailable')
      signal?.addEventListener('abort', onAbort, { once: true })
      this.active.choice = { title, text, options, finish }
      this.active.lastActivity = Date.now()
      void this.render()
    })
  }

  cancelChoice() { this.active?.choice?.finish('unavailable') }

  async setHostVisible(visible) {
    if (!this.active) return
    this.active.hidden = !visible
    await this.helper.request('appVisibility', { bundleId: HOST_BUNDLE_ID, hide: !visible, activate: visible }).catch(error => {
      this.log.debug?.(`computer-use: cannot ${visible ? 'show' : 'hide'} DeepSeek Harness: ${error.message}`)
    })
    this.schedule()
  }

  schedule() {
    if (this.timer) return
    this.timer = setTimeout(() => { this.timer = undefined; void this.render() }, 120)
  }

  /** The locale for a conversation's panel and cards. */
  locale(sessionId) { return resolveLocale(this.language(), this.feed.get(sessionId)?.detected) }

  state() {
    const id = this.active.sessionId
    const s = this.feed.touch(id)
    const locale = this.locale(id)
    const l = (key, vars) => translate(locale, `live.${key}`, vars)
    const full = this.grants.hasFull(id)
    const needs = this.feed.needsInput(id) || this.active.asking > 0
    return {
      show: true,
      corner: this.config.miniCorner,
      title: s.title || l('title'),
      status: needs ? l('needs') : full ? l('fullControl') : l('working'),
      current: (() => { const r = [...s.steps].reverse().find(x => x.status === 'running'); return r ? describeStep(r.name, r.args, locale, id => this.elementNames.get(id)) : '' })(),
      state: needs ? 'needs-input' : 'running',
      steps: s.steps.slice(-MAX_STEPS).map(x => {
        const label = describeStep(x.name, x.args, locale, id => this.elementNames.get(id))
        // Never show what was about to go into a password field.
        const typing = (x.name === 'app_type' || x.name === 'type') && x.status === 'running'
        const shown = x.guard === 'PASSWORD_FIELD' ? l('typingHidden') : typing ? l('typing') : label
        if (x.name === '__injection') return { label: `${label} · ${safeguardText(locale, 'INJECTION_SUSPECTED')}`, status: 'blocked' }
        return { label: x.guard ? l('blockedStep', { step: shown, reason: safeguardText(locale, x.guard) }) : shown, status: x.status }
      }),
      reply: s.reply || (s.running ? l('thinking') : ''),
      needsInput: needs && this.active.hidden ? l('needs') : '',
      ...(this.active.choice && !this.active.takeover ? {
        takeover: {
          title: this.active.choice.title,
          text: this.active.choice.text.length > PANEL_TEXT_MAX ? `${this.active.choice.text.slice(0, PANEL_TEXT_MAX - 1)}…` : this.active.choice.text,
          done: buttonTitle(this.active.choice.options[0]),
          middle: this.active.choice.options.length > 2 ? buttonTitle(this.active.choice.options[1]) : undefined,
          cancel: buttonTitle(this.active.choice.options.at(-1)),
        },
        status: l('choose'),
        state: 'needs-input',
      } : {}),
      ...(this.active.takeover ? {
        takeover: {
          title: l('takeoverTitle', { app: this.active.takeover.app }),
          text: `${this.active.takeover.instructions}\n\n${l('takeoverNote')}`,
          done: l('takeoverDone'), cancel: l('takeoverCancel'),
        },
        status: l('yourTurn'),
        state: 'needs-input',
      } : {}),
      labels: { open: l('open'), placeholder: l('placeholder'), stop: l('stop'), collapse: l('collapse'), expand: l('expand'), send: l('send') },
    }
  }

  async render() {
    if (!this.active) return
    await this.helper.request('mini', this.state()).catch(error => this.log.debug?.(`computer-use: mini panel: ${error.message}`))
  }

  /**
   * The native helper stopped (crash or kill): the panel and glow are gone with it. Forget the live view
   * and bring DSH back (this starts a fresh helper), so the user is not left with DSH hidden.
   */
  async helperLost() {
    const active = this.active
    if (!active) return
    this.active = undefined
    clearInterval(this.watchdog)
    this.watchdog = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    active.choice?.finish?.('unavailable')
    active.takeover?.finish?.('cancel')
    await this.helper.request('appVisibility', { bundleId: HOST_BUNDLE_ID, hide: false, activate: true }).catch(() => {})
    this.log.warn?.('computer-use: live view ended because the native helper stopped')
  }

  async exit(reason, { showHost = true } = {}) {
    const active = this.active
    if (!active) return
    this.active = undefined
    clearInterval(this.watchdog)
    this.watchdog = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    if (showHost) {
      // The card grows back into DSH's window, then DSH comes forward.
      await this.helper.request('liveExit', { bundleId: HOST_BUNDLE_ID }, { timeoutMs: 8000 }).catch(() => {})
    } else {
      await this.helper.request('mini', { show: false }).catch(() => {})
      await this.helper.request('effect', { kind: 'glow', level: 0 }).catch(() => {})
    }
    this.log.info?.(`computer-use: live view ended (${reason})`)
  }

  /** Buttons and the steer box of the panel. */
  async onPanel(event) {
    const active = this.active
    if (!active) return
    const controller = this.ctx.get?.('sessionController')
    switch (event.action) {
      case 'takeover-done':
        if (active.takeover) active.takeover.finish('done'); else active.choice?.finish(active.choice.options[0])
        return
      case 'takeover-middle': if (!active.takeover && active.choice?.options.length > 2) active.choice.finish(active.choice.options[1]); return
      case 'takeover-cancel':
        if (active.takeover) active.takeover.finish('cancel'); else active.choice?.finish(active.choice.options.at(-1))
        return
      case 'expand':
        this.dismissed.add(active.sessionId)
        await this.exit('expanded')
        break
      case 'stop':
        this.grants.releaseFull(active.sessionId, 'stopped from the mini panel')
        try { await controller?.cancel?.({ sessionId: active.sessionId }) } catch (error) { this.log.warn?.('computer-use: cancel failed', error) }
        await this.exit('stopped')
        break
      case 'send': {
        const text = String(event.text ?? '').trim()
        if (!text) return
        if (!controller?.prompt) { this.log.warn?.('computer-use: no session controller; cannot send from the mini panel'); return }
        const running = this.feed.get(active.sessionId)?.running
        try {
          await controller.prompt({
            requestId: randomUUID(), sessionId: active.sessionId, mode: running ? 'steer' : 'queue',
            content: [{ type: 'text', text }],
          }, AbortSignal.timeout(15_000))
        } catch (error) { this.log.warn?.('computer-use: sending from the mini panel failed', error) }
        break
      }
    }
  }
}
