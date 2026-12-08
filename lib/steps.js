// Turns the official Computer Use actions into one short line each for the progress card. An action is a
// `cua` call: { method, params }. Application handles become app names, and element ids the names of the
// controls they stand for, both learned from earlier results in the same conversation.
import { translator } from './i18n.js'

const clip = (text, n) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

const MOD = { cmd: '⌘', command: '⌘', meta: '⌘', ctrl: '⌃', control: '⌃', alt: '⌥', option: '⌥', shift: '⇧', fn: 'fn' }
const KEY = { return: '↩', enter: '↩', tab: '⇥', escape: '⎋', esc: '⎋', delete: '⌫', backspace: '⌫', left: '←', right: '→', up: '↑', down: '↓', space: 'Space' }

/** A key and its modifiers as keycaps: ("s", ["cmd", "shift"]) → "⇧⌘S". */
export function keycaps(key, modifiers = []) {
  const k = String(key ?? '')
  const name = KEY[k.toLowerCase()] ?? (k.length === 1 ? k.toUpperCase() : k)
  const order = ['ctrl', 'control', 'alt', 'option', 'shift', 'cmd', 'command', 'meta', 'fn']
  const mods = [...(modifiers ?? [])].map(m => String(m).toLowerCase()).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return mods.map(m => MOD[m] ?? m).join('') + name
}

/** What the conversation has learned so far: app handles → names, element ids → control names. */
export class Names {
  constructor() { this.apps = new Map(); this.elements = new Map() }

  /** Learn from an action's result. */
  learn(method, params, resultText) {
    let r
    try { r = JSON.parse(resultText) } catch { r = undefined }
    if (method === 'getApp' && r?.appHandle && r.name) this.apps.set(r.appHandle, r.name)
    if ((method === 'getState' || method === 'getAccessibilityTree') && typeof (r?.tree ?? resultText) === 'string') {
      // Tree lines look like:  - [12] AXButton "Save" …
      for (const m of String(r?.tree ?? resultText).matchAll(/\[(\w+)\]\s+AX\w+[^"\n]*"([^"\n]{1,60})"/g)) this.elements.set(m[1], m[2])
      if (this.elements.size > 3000) this.elements = new Map([...this.elements].slice(-1500))
    }
  }

  app(params) { return this.apps.get(params?.appHandle) }
  element(params) { return this.elements.get(String(params?.elementId ?? params?.element ?? params?.id ?? '')) }
}

/**
 * One line for an action, or undefined for bookkeeping not worth showing.
 * @param {string} method
 * @param {object} params
 */
export function describeAction(method, params = {}, locale = 'en', names = new Names()) {
  const tr = translator(locale)
  const app = names.app(params) ?? params.appName ?? tr('steps.thisApp')
  const step = (key, vars = {}) => tr(`steps.${key}`, { app, ...vars })
  const named = names.element(params)
  switch (method) {
    case 'getCapabilities': return step('capabilities')
    case 'getApp': return step('getApp', { app: clip(params.selector, 30) })
    case 'findApps': return params.query ? step('findAppsQuery', { query: clip(params.query, 24) }) : step('findApps')
    case 'listApps': case 'getState': if (method === 'listApps' || !params.appHandle) return step('listApps')
      return params.showDiff ? step('readChanges') : step('readContent')
    case 'getAccessibilityTree': return params.showDiff ? step('readChanges') : step('readContent')
    case 'listWindows': return step('listWindows')
    case 'show': return step('show')
    case 'activate': return step('activate')
    case 'launch': return step('launch')
    case 'screenshot': return step('screenshot')
    case 'click': {
      const clicks = Number(params.clickCount ?? params.clicks ?? 1)
      if (params.button === 'right') return step('rightClick')
      if (clicks === 2) return step('doubleClick')
      return named ? step('clickNamed', { name: clip(named, 24) }) : step('click')
    }
    case 'invoke': case 'performAction': return named ? step('invoke', { name: clip(named, 24) }) : step('invokeIn')
    case 'typeText': return step('type', { text: clip(params.text, 24) })
    case 'paste': return step('paste', { text: clip(params.text, 24) })
    case 'setValue': return step('setValue', { text: clip(params.value ?? params.text, 24) })
    case 'pressKey': return step('key', { keys: keycaps(params.key, params.modifiers) })
    case 'sendKeyEvent': return params.direction === 'up' ? undefined : step('key', { keys: keycaps(params.key, params.modifiers) })
    case 'scroll': return step('scroll', { direction: tr(`steps.directions.${params.direction ?? 'down'}`) })
    case 'drag': return step('drag')
    case 'mouseMove': return step('hover')
    case 'selectText': return step('select')
    case 'listActions': case 'getActionSchema': return step('actions')
    default: return step('other', { method: String(method ?? '') })
  }
}
