// Localization of everything the user sees: English and Simplified Chinese; English is the fallback.
// The language setting is one of: 'en', 'zh-CN', or 'auto' (the default: DSH's own interface language when the
// settings page has reported it, else the language the user writes in).
import en from './locales/en.js'
import zhCN from './locales/zh-CN.js'

export const LOCALES = { en, 'zh-CN': zhCN }
export const DEFAULT_LOCALE = 'en'
export const LANGUAGE_SETTINGS = ['en', 'zh-CN', 'auto']

const CJK = /[㐀-鿿]/u

/** 'zh', 'zh_CN', 'zh-Hans'… → 'zh-CN'; 'en-US' → 'en'; anything else → undefined. */
export function normalizeLocale(value) {
  const v = String(value ?? '').trim().toLowerCase().replace('_', '-')
  if (!v) return undefined
  if (v === 'auto') return 'auto'
  if (v.startsWith('zh')) return 'zh-CN'
  if (v.startsWith('en')) return 'en'
  return undefined
}

/** The language a piece of the user's own writing is in. */
export function detectLocale(text) {
  return CJK.test(String(text ?? '')) ? 'zh-CN' : 'en'
}

/** The locale to show: a fixed setting, or with 'auto' the detected language (English when unknown). */
export function resolveLocale(setting, detected) {
  const s = normalizeLocale(setting) ?? DEFAULT_LOCALE
  if (s !== 'auto') return s
  return normalizeLocale(detected) ?? DEFAULT_LOCALE
}

function lookup(table, key) {
  let v = table
  for (const part of String(key).split('.')) {
    if (v == null || typeof v !== 'object') return undefined
    v = v[part]
  }
  return v
}

/**
 * The string for `key` in `locale`, falling back to English, with {placeholders} filled from `vars`.
 * Objects (e.g. a group of labels) are returned as they are.
 */
export function t(locale, key, vars = {}) {
  const v = lookup(LOCALES[locale] ?? LOCALES[DEFAULT_LOCALE], key) ?? lookup(LOCALES[DEFAULT_LOCALE], key)
  if (v === undefined) return key
  if (typeof v !== 'string') return v
  return v.replace(/\{(\w+)\}/g, (m, name) => (vars[name] === undefined ? m : String(vars[name])))
}

/** A translator bound to one locale. */
export function translator(locale) {
  const fn = (key, vars) => t(locale, key, vars)
  fn.locale = locale
  fn.list = (items) => (items ?? []).join(t(locale, 'list.sep'))
  return fn
}
