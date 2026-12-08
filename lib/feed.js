// Folds a conversation's events into what the progress card shows: its title, the official Computer Use
// actions as steps, DeepSeek's latest reply, and whether the turn is running. Actions arrive as
// `tool/ptc-dispatch-start` / `tool/ptc-dispatch` (a program calling `cua`) or as a direct `cua` tool call.
import { detectLocale } from './i18n.js'
import { Names } from './steps.js'

const MAX_SESSIONS = 32
const MAX_STEPS = 40

const parse = (raw) => {
  if (raw && typeof raw === 'object') return raw
  try { return JSON.parse(raw ?? '{}') } catch { return {} }
}
const textOf = (content) => (content ?? []).filter(p => p?.type === 'text').map(p => p.text).join('\n')

export class SessionFeed {
  constructor() { this.sessions = new Map() }

  get(id) { return this.sessions.get(id) }

  touch(id) {
    let s = this.sessions.get(id)
    if (!s) {
      s = { title: '', detected: undefined, steps: [], reply: '', running: false, userText: '', names: new Names() }
      this.sessions.set(id, s)
      if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value)
    }
    return s
  }

  push(s, step) {
    s.steps.push(step)
    if (s.steps.length > MAX_STEPS) s.steps.splice(0, s.steps.length - MAX_STEPS)
  }

  /**
   * @returns {undefined | 'update' | 'action' | 'turn-end'} what changed; 'action' when Computer Use acted
   */
  apply(id, event) {
    if (!id || !event || typeof event.type !== 'string') return undefined
    const d = event.data ?? {}
    const s = this.touch(id)
    switch (event.type) {
      case 'session/title': if (d.title) s.title = String(d.title); return 'update'
      case 'user/message': {
        // Only what the person typed: DSH also injects context as user messages.
        if (d.source?.kind !== 'user') return undefined
        const text = textOf(d.content)
        if (text) { s.detected = detectLocale(text); s.userText = `${s.userText}\n${text}`.slice(-8000) }
        return undefined
      }
      case 'turn/start': Object.assign(s, { running: true, steps: [], reply: '' }); return 'update'
      case 'assistant/message': {
        const text = textOf(d.message?.content).trim()
        if (text) s.reply = text.length > 600 ? `${text.slice(0, 599)}…` : text
        return 'update'
      }
      case 'tool/ptc-dispatch-start': {
        if (d.name !== 'cua') return undefined
        const a = parse(d.arguments)
        this.push(s, { id: String(d.subCallId ?? ''), method: a.method, params: a.params ?? {}, status: 'running' })
        return 'action'
      }
      case 'tool/ptc-dispatch': {
        if (d.name !== 'cua') return undefined
        const a = parse(d.arguments)
        const step = s.steps.find(x => x.id === String(d.subCallId ?? ''))
        const text = textOf(d.content)
        s.names.learn(a.method, a.params ?? {}, text)
        if (step) step.status = d.isError ? 'error' : 'done'
        return 'update'
      }
      case 'tool/call': {
        if (d.name !== 'cua') return undefined
        const a = parse(d.arguments)
        this.push(s, { id: String(d.callId ?? ''), method: a.method, params: a.params ?? {}, status: 'running' })
        return 'action'
      }
      case 'tool/result': {
        const callId = String(d.message?.toolCallId ?? d.callId ?? '')
        const step = s.steps.find(x => x.id === callId)
        if (!step) return undefined
        s.names.learn(step.method, step.params, textOf(d.message?.content))
        step.status = d.message?.isError ? 'error' : 'done'
        return 'update'
      }
      case 'turn/end':
        s.running = false
        for (const x of s.steps) if (x.status === 'running') x.status = 'done'
        return 'turn-end'
      default: return undefined
    }
  }
}
