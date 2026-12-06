// Records kept as files in the plugin's data folder and opened from Settings, instead of being shown there:
// the safeguards in force, and a readable copy of the action history (the audit log itself stays JSON lines).
import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCALES } from './i18n.js'

const strings = (locale) => (LOCALES[locale] ?? LOCALES.en).records

/** Write the safeguards file (as they stand now, see safeguards.js) and return its path. */
export function writeSafeguards(dir, locale, rules, { idleMinutes }) {
  const s = strings(locale)
  const lines = [`# ${s.safeguardsTitle}`, '']
  for (const r of rules) lines.push(`## ${r.what}${r.on ? '' : ` (${s.offLabel})`}`, '', r.text, '', `> ${s.example}: ${r.example}`, '')
  lines.push(s.idleRelease.replace('{minutes}', String(idleMinutes)), '')
  return save(dir, 'safeguards.md', lines.join('\n'))
}

/** Write a readable copy of the action history (newest first) and return its path. */
export function writeHistory(dir, locale, entries) {
  const s = strings(locale)
  const lines = [`# ${s.historyTitle}`, '', s.historyNote, '']
  if (!entries.length) lines.push(s.historyEmpty)
  for (const e of entries) {
    const when = new Date(e.t).toLocaleString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', { hour12: false })
    const what = [e.tool, e.app].filter(Boolean).join(' · ')
    const outcome = e.ok ? `ok${e.ms !== undefined ? ` (${e.ms} ms)` : ''}` : `${s.blocked}: ${(LOCALES[locale] ?? LOCALES.en).safeguards?.[e.code] ?? e.code ?? 'error'}`
    const detail = summarize(e.args)
    lines.push(`- ${when}  ${what}  ${outcome}${detail ? `  ${detail}` : ''}`)
  }
  lines.push('')
  return save(dir, 'history.md', lines.join('\n'))
}

/** Open a file with its default app. */
export function openFile(path) {
  return new Promise((resolve, reject) => execFile('/usr/bin/open', [path], { timeout: 10_000 }, err => (err ? reject(err) : resolve())))
}

function summarize(a = {}) {
  if (a.keys) return a.keys
  if (a.text) return a.text
  if (a.path) return Array.isArray(a.path) ? a.path.join(' → ') : String(a.path)
  if (a.url) return a.url
  if (a.coordinate) return `[${a.coordinate.join(', ')}]`
  if (a.element) return a.element
  if (a.apps) return a.apps.join(', ')
  return ''
}

function save(dir, name, text) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, name)
  writeFileSync(path, text, { mode: 0o600 })
  try { chmodSync(path, 0o600) } catch { /* best effort */ }
  return path
}
