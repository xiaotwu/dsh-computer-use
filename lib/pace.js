// Action budget and loop detection. A runaway agent — misled by an injection, stuck on a control that does
// not respond, or retrying the same click forever — keeps acting until someone notices. The plugin counts
// input actions per turn and spots the same action repeated with no progress, then asks the user.

/** Input actions (names without the app_ prefix). Screenshots, zoom, reading elements and waiting are free. */
export const INPUT_ACTIONS = new Set(['click', 'double_click', 'triple_click', 'right_click', 'left_click', 'middle_click',
  'type', 'key', 'scroll', 'drag', 'left_click_drag', 'menu', 'mouse_move', 'left_mouse_down', 'left_mouse_up', 'hold_key', 'focus',
  'browser_navigate', 'browser_tab'])

/** Actions that legitimately repeat many times in a row while the screen changes (reading a long page). */
const REPEATABLE = new Set(['scroll'])

const baseName = (name) => String(name ?? '').replace(/^app_/, '')

/** Stable fingerprint of an action: its name and arguments, key order ignored, screenshot flags dropped. */
export function fingerprint(name, args) {
  const clean = (v) => {
    if (Array.isArray(v)) return v.map(clean)
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().filter(k => k !== 'screenshot' && v[k] !== undefined).map(k => [k, clean(v[k])]))
    }
    return v
  }
  return `${baseName(name)} ${JSON.stringify(clean(args ?? {}))}`
}

/**
 * Per-conversation tracker.
 * - budget: input actions this turn; at the limit the user decides whether to go on (another full budget).
 * - loop: the same action repeated until `loopRepeats` screenshots in a row showed no change, or
 *   `loopHardRepeats` times whatever the screen did (a blinking caret changes every capture).
 */
export class Pace {
  constructor({ budget = 150, loopRepeats = 5, loopHardRepeats = 12 } = {}) {
    this.opts = { budget, loopRepeats, loopHardRepeats }
    this.sessions = new Map()
  }

  state(session) {
    let s = this.sessions.get(session)
    if (!s) this.sessions.set(session, s = { count: 0, limit: this.opts.budget, fp: '', streak: 0, still: 0, shot: '', changed: false, looked: false })
    return s
  }

  /** A screenshot of this conversation's target was taken; `hash` identifies its pixels. */
  screen(session, hash) {
    const s = this.state(session)
    if (s.shot && hash !== s.shot) s.changed = true
    else if (s.shot) s.looked = true // the same pixels as last time
    s.shot = hash
  }

  /**
   * Record an action about to run.
   * @returns {{ kind: 'budget', count: number } | { kind: 'loop', repeats: number, action: string } | undefined}
   *   a reason to stop and ask, or nothing
   */
  note(session, name, args) {
    const base = baseName(name)
    if (!INPUT_ACTIONS.has(base)) return undefined
    const s = this.state(session)
    s.count++
    const fp = fingerprint(name, args)
    if (fp === s.fp) {
      s.streak++
      // Only a screenshot that shows nothing changed is evidence of no progress.
      s.still = s.changed ? 1 : s.looked ? s.still + 1 : s.still
    } else {
      s.fp = fp
      s.streak = 1
      s.still = 1
    }
    s.changed = false
    s.looked = false
    if (this.opts.budget > 0 && s.count > s.limit) return { kind: 'budget', count: s.count - 1 }
    if (this.opts.loopRepeats > 0 && s.still >= this.opts.loopRepeats) return { kind: 'loop', repeats: s.still, action: base }
    if (this.opts.loopHardRepeats > 0 && !REPEATABLE.has(base) && s.streak >= this.opts.loopHardRepeats) return { kind: 'loop', repeats: s.streak, action: base }
    return undefined
  }

  /** The user said go on: a fresh budget from here, and the repeat counters start over. */
  allow(session, kind) {
    const s = this.state(session)
    if (kind === 'budget') s.limit = s.count - 1 + this.opts.budget
    s.streak = 0
    s.still = 0
    s.fp = ''
  }

  /** The action was not run after all (the user stopped it). */
  undo(session) {
    const s = this.state(session)
    s.count = Math.max(0, s.count - 1)
  }

  /** The turn ended: the next one starts with a full budget. */
  reset(session) { this.sessions.delete(session) }
}
