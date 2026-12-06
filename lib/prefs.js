// Preferences the user changes in Settings → Computer Use, kept in <dataDir>/settings.json (private to the
// user). They override the plugin configuration of the same name.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { LANGUAGE_SETTINGS, normalizeLocale } from './i18n.js'

export class Prefs {
  /** @param {{ file: string, defaults: { language?: string, closeTabs?: boolean }, log?: any }} options */
  constructor({ file, defaults = {}, log }) {
    this.file = file
    this.defaults = defaults
    this.log = log ?? console
    this.values = this.load()
  }

  load() {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      return data && typeof data === 'object' ? data : {}
    } catch { return {} }
  }

  /** 'en', 'zh-CN' or 'auto' (follow DSH's own interface language; the default). */
  language() {
    const v = normalizeLocale(this.values.language) ?? normalizeLocale(this.defaults.language)
    return v && LANGUAGE_SETTINGS.includes(v) ? v : 'auto'
  }

  setLanguage(value) {
    const v = normalizeLocale(value)
    if (!v || !LANGUAGE_SETTINGS.includes(v)) throw new Error(`unsupported language "${value}"`)
    this.values = { ...this.values, language: v }
    this.save()
    return v
  }

  /** Keep a history of actions (on unless the user turns it off). */
  history() { return this.values.history !== false }

  /** Use that history to help later tasks in the same apps (on unless the user turns it off). */
  learn() { return this.history() && this.values.learn !== false }

  /** The language DSH's own interface is in, as the settings page last reported it. */
  appLocale() { return normalizeLocale(this.values.appLocale) }

  setFlag(name, value) {
    if (!['history', 'learn', 'closeTabs'].includes(name)) throw new Error(`unknown setting "${name}"`)
    this.values = { ...this.values, [name]: Boolean(value) }
    this.save()
    return Boolean(value)
  }

  setAppLocale(value) {
    const v = normalizeLocale(value)
    if (!v || v === 'auto' || v === this.values.appLocale) return this.appLocale()
    this.values = { ...this.values, appLocale: v }
    this.save()
    return v
  }

  /** Close the browser tabs the agent opened when its task ends (off unless the user turns it on). */
  closeTabs() {
    return Boolean(this.values.closeTabs ?? this.defaults.closeTabs ?? false)
  }

  setCloseTabs(value) {
    this.values = { ...this.values, closeTabs: Boolean(value) }
    this.save()
    return this.closeTabs()
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(this.values, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, this.file)
    try { chmodSync(this.file, 0o600) } catch { /* best effort */ }
  }
}
