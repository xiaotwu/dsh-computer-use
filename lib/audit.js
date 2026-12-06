// Append-only record of every computer-use action: which conversation, which tool, which app, and how it
// ended. Typed text and clipboard contents are never written, only their length.
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { maskSecrets } from './injection.js'

const MAX_BYTES = 5 * 1024 * 1024
const SECRET_KEYS = new Set(['text'])

/**
 * Window titles often carry content (a sticky note's first line, a mail subject, a document name): keep only
 * the start, with anything that looks like a credential masked.
 */
export function shortTitle(title, max = 48) {
  if (typeof title !== 'string') return title
  const t = maskSecrets(title.replace(/\s+/g, ' ').trim())
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** Arguments as they may be written: secrets replaced by their length, long values cut. */
export function redact(tool, args = {}) {
  const out = {}
  for (const [k, v] of Object.entries(args ?? {})) {
    if (SECRET_KEYS.has(k) && typeof v === 'string') out[k] = `<${v.length} chars>`
    else if (k === 'actions' && Array.isArray(v)) out[k] = v.map(a => redact(tool, a))
    else if (typeof v === 'string') out[k] = v.length > 200 ? `${v.slice(0, 200)}…` : v
    else out[k] = v
  }
  return out
}

export class AuditLog {
  /** @param {{ file: string, log?: any, enabled?: () => boolean }} options */
  constructor({ file, log, enabled = () => true }) {
    this.file = file
    this.log = log ?? console
    /** The user can turn the history off in Settings: nothing is written then. */
    this.enabled = enabled
    this.recent = []
    // An existing log from an older version may be readable by others: tighten it now.
    try { if (existsSync(this.file)) { chmodSync(this.file, 0o600); chmodSync(dirname(this.file), 0o700); this.secured = true } } catch { /* best effort */ }
  }

  write(entry) {
    if (!this.enabled()) return
    const record = { t: new Date().toISOString(), ...entry }
    if (record.target) record.target = shortTitle(record.target)
    this.recent.push(record)
    if (this.recent.length > 200) this.recent.splice(0, this.recent.length - 200)
    try {
      // Only the user can read the record of what was done on their computer.
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      if (existsSync(this.file) && statSync(this.file).size > MAX_BYTES) renameSync(this.file, `${this.file}.1`)
      appendFileSync(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600 })
      if (!this.secured) { this.secured = true; chmodSync(this.file, 0o600); chmodSync(dirname(this.file), 0o700) }
    } catch (error) {
      this.log.warn?.('computer-use: could not write the audit log', error)
    }
  }

  /** Delete the history, including the rotated older part. */
  clear() {
    this.recent = []
    for (const f of [this.file, `${this.file}.1`]) { try { unlinkSync(f) } catch { /* not there */ } }
  }

  /**
   * The latest entries, newest first, read from disk so earlier runs are included. Only the end of the file
   * is read: the settings page asks every few seconds and the log grows to 5 MB.
   */
  tail(limit = 50) {
    try {
      const size = statSync(this.file).size
      const length = Math.min(size, 256 * 1024)
      const buf = Buffer.alloc(length)
      const fd = openSync(this.file, 'r')
      try { readSync(fd, buf, 0, length, size - length) } finally { closeSync(fd) }
      let text = buf.toString('utf8')
      if (length < size) text = text.slice(text.indexOf('\n') + 1) // drop the partial first line
      const lines = text.trim().split('\n').slice(-limit)
      return lines.map(l => { try { return JSON.parse(l) } catch { return undefined } }).filter(Boolean).reverse()
    } catch {
      return [...this.recent].slice(-limit).reverse()
    }
  }
}
