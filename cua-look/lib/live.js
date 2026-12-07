// The progress card. While the official Computer Use acts in a conversation, DeepSeek Harness folds into a
// compact floating card in a corner of the screen: the conversation title, each action as a step, DeepSeek's
// latest reply, a box to steer the running turn, Stop and Expand. When an approval waits, DSH comes back so it
// can be answered there; when the turn ends, the card grows back into DSH. Nothing here acts on any app.
import { randomUUID } from 'node:crypto'
import { resolveLocale, t as translate } from './i18n.js'
import { SessionFeed } from './feed.js'
import { describeAction, keycaps } from './steps.js'

/** DeepSeek Harness itself: the app this plugin runs in. */
export const HOST_BUNDLE_ID = process.env.__CFBundleIdentifier || 'com.deepseek.dsh'

const MAX_STEPS = 6

export class LiveView {
  /** @param {{ ctx: any, helper: any, config: any, log: any, language: () => string }} options */
  constructor({ ctx, helper, config, log, language }) {
    this.ctx = ctx
    this.helper = helper
    this.config = config
    this.log = log
    this.language = language
    this.feed = new SessionFeed()
    /** @type {undefined | { sessionId: string, hidden: boolean, watching: boolean, lastActivity: number, pending?: { app: string } }} */
    this.active = undefined
    /** Approvals waiting in each conversation (from the approval card in the page). */
    this.pending = new Map()
    /** Conversations whose user pressed Expand: stay out of the way until the turn ends. */
    this.dismissed = new Set()
    this.timer = undefined
  }

  get enabled() { return this.config.liveView !== false }

  locale(sessionId) { return resolveLocale(this.language(), this.feed.get(sessionId)?.detected) }

  onSessionEvent(session, event) {
    const id = String(session?.id ?? '')
    const change = this.feed.apply(id, event)
    if (!change) return
    if (this.active?.sessionId === id) this.active.lastActivity = Date.now()
    if (change === 'turn-end') {
      this.dismissed.delete(id)
      if (this.active?.sessionId === id) void this.exit('done')
      return
    }
    if (change === 'action') {
      const s = this.feed.get(id)
      const last = s?.steps.at(-1)
      if (s?.running && !this.dismissed.has(id)) void this.enter(id)
      if (last?.method === 'pressKey' && this.active?.sessionId === id && this.active.watching) {
        void this.helper.request('effect', { kind: 'keys', text: keycaps(last.params.key, last.params.modifiers) }).catch(() => {})
      }
    }
    if (this.active?.sessionId === id) this.schedule()
  }

  /** The official Computer Use started acting in this conversation. */
  async enter(sessionId) {
    if (!this.enabled || this.active?.sessionId === sessionId) return
    if (this.active) await this.exit('switched')
    // Were you looking at DSH? Then fold it into the card with a toast; if you were busy elsewhere, stay quiet.
    const front = await this.helper.request('frontmost').catch(() => ({}))
    const watching = front.bundleId === HOST_BUNDLE_ID
    const pending = this.pending.get(sessionId)
    this.active = { sessionId, hidden: !pending && this.config.foldHost !== false, watching, lastActivity: Date.now() }
    this.startWatchdog()
    await this.helper.request('liveEnter', {
      ...this.state(), bundleId: HOST_BUNDLE_ID, quiet: !watching || this.config.foldHost === false || Boolean(pending),
      toast: translate(this.locale(sessionId), 'live.working'),
    }, { timeoutMs: 8000 }).catch(error => this.log.debug?.(`cua-look: live enter: ${error.message}`))
    if (!this.active?.hidden) await this.setHostVisible(true)
  }

  /** The page reports an approval waiting (or answered) in a conversation. */
  async setPending(sessionId, app) {
    if (app) this.pending.set(sessionId, { app: String(app) }); else this.pending.delete(sessionId)
    if (this.active?.sessionId !== sessionId) return
    // An approval is answered in DSH: bring it back while it waits, fold it again afterwards.
    if (app && this.active.hidden) await this.setHostVisible(true)
    else if (!app && !this.active.hidden && this.config.foldHost !== false && this.active.watching) await this.setHostVisible(false)
    this.schedule()
  }

  /** A turn that never reports its end must not leave DSH hidden. */
  startWatchdog() {
    clearInterval(this.watchdog)
    const idleMs = this.config.liveIdleMs ?? 5 * 60_000
    this.watchdog = setInterval(() => {
      const a = this.active
      if (!a) { clearInterval(this.watchdog); this.watchdog = undefined; return }
      if (!this.pending.has(a.sessionId) && Date.now() - a.lastActivity > idleMs) void this.exit('idle')
    }, Math.min(15_000, Math.max(50, idleMs / 2)))
    this.watchdog.unref?.()
  }

  async setHostVisible(visible) {
    if (!this.active) return
    this.active.hidden = !visible
    await this.helper.request('appVisibility', { bundleId: HOST_BUNDLE_ID, hide: !visible, activate: visible }).catch(error => {
      this.log.debug?.(`cua-look: cannot ${visible ? 'show' : 'hide'} DeepSeek Harness: ${error.message}`)
    })
    this.schedule()
  }

  schedule() {
    if (this.timer) return
    this.timer = setTimeout(() => { this.timer = undefined; void this.render() }, 120)
  }

  state() {
    const id = this.active.sessionId
    const s = this.feed.touch(id)
    const locale = this.locale(id)
    const l = (key, vars) => translate(locale, `live.${key}`, vars)
    const pending = this.pending.get(id)
    const label = (x) => {
      const text = describeAction(x.method, x.params, locale, s.names)
      if (!text) return undefined
      if ((x.method === 'typeText' || x.method === 'paste') && x.status === 'running') return l('typing')
      return x.status === 'error' ? l('failed', { step: text }) : text
    }
    const steps = s.steps.map(x => ({ label: label(x), status: x.status === 'error' ? 'error' : x.status })).filter(x => x.label)
    const running = [...s.steps].reverse().find(x => x.status === 'running')
    return {
      show: true,
      corner: this.config.miniCorner ?? 'top-right',
      title: s.title || l('title'),
      status: pending ? l('approval', { app: pending.app }) : l('working'),
      current: running ? (label(running) ?? '') : '',
      state: pending ? 'needs-input' : 'running',
      steps: steps.slice(-MAX_STEPS),
      reply: s.reply || (s.running ? l('thinking') : ''),
      needsInput: pending && this.active.hidden ? l('needs') : '',
      labels: { open: l('open'), placeholder: l('placeholder'), stop: l('stop'), collapse: l('collapse'), expand: l('expand'), send: l('send') },
    }
  }

  async render() {
    if (!this.active) return
    await this.helper.request('mini', this.state()).catch(error => this.log.debug?.(`cua-look: card: ${error.message}`))
  }

  /** The helper stopped: its card is gone, so forget the live view and make sure DSH is visible. */
  async helperLost() {
    if (!this.active) return
    this.active = undefined
    clearInterval(this.watchdog)
    clearTimeout(this.timer)
    this.timer = undefined
    await this.helper.request('appVisibility', { bundleId: HOST_BUNDLE_ID, hide: false, activate: true }).catch(() => {})
  }

  async exit(reason) {
    const active = this.active
    if (!active) return
    this.active = undefined
    clearInterval(this.watchdog)
    this.watchdog = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    // The card grows back into DSH's window, then DSH comes forward.
    await this.helper.request('liveExit', { bundleId: HOST_BUNDLE_ID }, { timeoutMs: 8000 }).catch(() => {})
    if (!active.watching) await this.helper.request('appVisibility', { bundleId: HOST_BUNDLE_ID, hide: false, activate: false }).catch(() => {})
    this.log.info?.(`cua-look: progress card closed (${reason})`)
  }

  /** The card's buttons and its steer box. Stop and Send use DSH's own conversation controls. */
  async onPanel(event) {
    const active = this.active
    if (!active) return
    const controller = this.ctx.get?.('sessionController')
    switch (event.action) {
      case 'expand':
        this.dismissed.add(active.sessionId)
        await this.exit('expanded')
        break
      case 'stop':
        try { await controller?.cancel?.({ sessionId: active.sessionId }) } catch (error) { this.log.warn?.('cua-look: stop failed', error) }
        await this.exit('stopped')
        break
      case 'send': {
        const text = String(event.text ?? '').trim()
        if (!text || !controller?.prompt) return
        const running = this.feed.get(active.sessionId)?.running
        try {
          await controller.prompt({ requestId: randomUUID(), sessionId: active.sessionId, mode: running ? 'steer' : 'queue', content: [{ type: 'text', text }] }, AbortSignal.timeout(15_000))
        } catch (error) { this.log.warn?.('cua-look: sending from the card failed', error) }
        break
      }
    }
  }
}
