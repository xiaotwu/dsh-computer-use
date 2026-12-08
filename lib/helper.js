// JSON-lines RPC client for bin/look-helper. Starts the helper lazily, restarts it after a crash, and
// forwards unsolicited events (the progress card's buttons) to listeners.
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'

/** Requests that send input; aborting one also stops the helper mid-way (cancelInput skips its queue). */
const INPUT_METHODS = new Set(['type', 'key', 'click', 'drag', 'scroll', 'keyDown', 'mouseDown'])

export class HelperError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

export class Helper extends EventEmitter {
  /**
   * @param {{ path: string, timeoutMs?: number, log?: { debug?: Function, warn?: Function } }} options
   */
  constructor(options) {
    super()
    this.path = options.path
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.log = options.log ?? console
    this.child = undefined
    this.nextId = 1
    this.pending = new Map()
    this.buffer = ''
    this.closed = false
    this.env = options.env ?? {}
  }

  /** Close the helper: it leaves on its own once its input closes, bringing back anything it hid. */
  stop() {
    this.closed = true
    const child = this.child
    this.child = undefined
    try { child?.stdin.end() } catch { /* already gone */ }
  }

  available() {
    return process.platform === 'darwin' && existsSync(this.path)
  }

  start() {
    if (this.closed) throw new HelperError('HELPER_CLOSED', 'the plugin is shutting down')
    if (this.child) return this.child
    if (!this.available()) throw new HelperError('HELPER_MISSING', `native helper not found at ${this.path}; run "pnpm build"`)
    const child = spawn(this.path, [], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...this.env } })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => this.onData(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', text => this.log.debug?.(`look-helper: ${String(text).trim()}`))
    child.on('error', error => this.fail(child, new HelperError('HELPER_FAILED', error.message)))
    child.on('exit', (code, sig) => this.fail(child, new HelperError('HELPER_EXITED', `native helper exited (${sig ?? code})`)))
    child.stdin.on('error', () => { /* reported through exit */ })
    return child
  }

  fail(child, error) {
    if (this.child !== child) return
    this.child = undefined
    this.buffer = ''
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(error) }
    this.pending.clear()
    if (!this.closed) {
      this.log.warn?.(`cua-look: ${error.message}`)
      // Everything the helper drew (the card, the glow) is gone: let the plugin react.
      this.emit('lost', error)
    }
  }

  onData(chunk) {
    this.buffer += chunk
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      if (!line.trim()) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.event) { this.emit('event', message); continue }
      const entry = this.pending.get(message.id)
      if (!entry) continue
      this.pending.delete(message.id)
      clearTimeout(entry.timer)
      if (message.ok) entry.resolve(message.result)
      else entry.reject(new HelperError(message.error?.code ?? 'HELPER_ERROR', message.error?.message ?? 'native helper error'))
    }
  }

  /**
   * @param {string} method
   * @param {object} [params]
   * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
   */
  request(method, params = {}, options = {}) {
    const child = this.start()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const { signal } = options
      if (signal?.aborted) { reject(signal.reason ?? new HelperError('ABORTED', 'aborted')); return }
      const onAbort = () => {
        if (INPUT_METHODS.has(method)) this.request('cancelInput', {}, { timeoutMs: 2000 }).catch(() => {})
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        reject(signal.reason ?? new HelperError('ABORTED', 'aborted'))
      }
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        signal?.removeEventListener('abort', onAbort)
        reject(new HelperError('TIMEOUT', `${method} timed out`))
      }, options.timeoutMs ?? this.timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        timer,
        resolve: value => { signal?.removeEventListener('abort', onAbort); resolve(value) },
        reject: error => { signal?.removeEventListener('abort', onAbort); reject(error) },
      })
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  async close() {
    this.closed = true
    const child = this.child
    if (!child) return
    try { await this.request('overlay', { show: false }, { timeoutMs: 1000 }) } catch { /* best effort */ }
    this.child = undefined
    for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(new HelperError('HELPER_CLOSED', 'computer use stopped')) }
    this.pending.clear()
    child.stdin.end()
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGTERM') }, 500).unref?.()
  }
}
