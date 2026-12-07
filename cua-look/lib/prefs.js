// Preferences set in Settings → Computer Use Look, kept in <dataDir>/settings.json (private to the user).
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { normalizeLocale } from './i18n.js'

/** Switches on the settings page; all on unless the user turns them off. */
export const FLAGS = ['card', 'fold', 'recommend']

export class Prefs {
  /** @param {{ file: string, log?: any }} options */
  constructor({ file, log }) {
    this.file = file
    this.log = log ?? console
    this.values = this.load()
  }

  load() {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      return data && typeof data === 'object' ? data : {}
    } catch { return {} }
  }

  flag(name) { return this.values[name] !== false }

  flags() { return Object.fromEntries(FLAGS.map(name => [name, this.flag(name)])) }

  setFlag(name, value) {
    if (!FLAGS.includes(name)) throw new Error(`unknown setting "${name}"`)
    this.values = { ...this.values, [name]: Boolean(value) }
    this.save()
    return Boolean(value)
  }

  /** The language DSH's own interface is in, as the page last reported it. */
  appLocale() { return normalizeLocale(this.values.appLocale) }

  setAppLocale(value) {
    const v = normalizeLocale(value)
    if (!v || v === 'auto' || v === this.values.appLocale) return this.appLocale()
    this.values = { ...this.values, appLocale: v }
    this.save()
    return v
  }

  save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, `${JSON.stringify(this.values, null, 2)}\n`, { mode: 0o600 })
      renameSync(tmp, this.file)
      chmodSync(this.file, 0o600)
    } catch (error) { this.log.warn?.('cua-look: could not save settings', error) }
  }
}
