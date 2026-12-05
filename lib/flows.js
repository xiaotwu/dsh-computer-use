// Cross-app data flow. Text read in one app (an email, a document, a web page) and then typed or pasted into
// another app or web page is how data leaves: an injection says "copy this into that form". The plugin keeps
// fingerprints of what it read — never the text — and asks before a large piece of it goes somewhere else.

const CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/u

/** Words for Latin text, single characters for Chinese / Japanese / Korean; punctuation dropped. */
export function tokens(text) {
  const out = []
  for (const m of String(text ?? '').toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0]
    if (CJK.test(w)) { for (const ch of w) out.push(ch) } else out.push(w)
  }
  return out
}

/** 32-bit FNV-1a: fingerprints are kept, not the text. */
function hash(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h
}

/** Overlapping runs of `size` tokens. */
export function shingles(text, size = 5) {
  const t = tokens(text)
  const out = []
  for (let i = 0; i + size <= t.length; i++) out.push(hash(t.slice(i, i + size).join(' ')))
  return out
}

/**
 * Per conversation: fingerprint → the apps it was read in ('user' for what the user wrote themselves).
 * Bounded; the oldest fingerprints go first.
 */
export class FlowTracker {
  constructor({ minChars = 40, ratio = 0.5, max = 60_000 } = {}) {
    this.opts = { minChars, ratio, max }
    this.sessions = new Map()
  }

  store(session) {
    let m = this.sessions.get(session)
    if (!m) this.sessions.set(session, m = new Map())
    return m
  }

  /** Text was read from `source` (an app name, or 'user'). Each fingerprint remembers every app it was seen in. */
  read(session, source, text) {
    const m = this.store(session)
    for (const h of shingles(text)) {
      const was = m.get(h)
      if (was !== undefined) m.delete(h) // refresh its age
      m.set(h, was ? new Set([...was, source]) : new Set([source]))
    }
    while (m.size > this.opts.max) m.delete(m.keys().next().value)
  }

  /**
   * Text is about to go into `target`. Large text that mostly came from one other app is a flow.
   * @returns {{ source: string, chars: number, share: number } | undefined}
   */
  check(session, target, text) {
    const t = String(text ?? '')
    if (t.replace(/\s+/g, ' ').trim().length < this.opts.minChars) return undefined
    const m = this.sessions.get(session)
    if (!m) return undefined
    const hs = shingles(t)
    if (hs.length < 4) return undefined
    const counts = new Map()
    let user = 0
    for (const h of hs) {
      const seen = m.get(h)
      if (!seen) continue
      if (seen.has('user')) { user++; continue }
      if (seen.has(target)) continue // already in the app it is going into: nothing new leaves
      for (const src of seen) counts.set(src, (counts.get(src) ?? 0) + 1)
    }
    if (user / hs.length >= this.opts.ratio) return undefined // the user gave this text
    let best
    for (const [source, n] of counts) if (!best || n > best.n) best = { source, n }
    if (!best || best.n / hs.length < this.opts.ratio) return undefined
    return { source: best.source, chars: t.trim().length, share: best.n / hs.length }
  }

  reset(session) { this.sessions.delete(session) }
}
