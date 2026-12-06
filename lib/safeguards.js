// The safeguards as they stand right now: built from the plugin configuration (DSH's configuration file), the
// tier overrides and the apps the user never allows, so the Safeguards tab and file always match what the
// plugin enforces. A safeguard turned off in the configuration is shown as off, with the option that did it.
import { LOCALES } from './i18n.js'

const ORDER = ['browsers', 'terminals', 'passwords', 'plan', 'highImpact', 'links', 'watching', 'flow', 'injection',
  'systemKeys', 'clipboard', 'saving', 'pace', 'locked', 'shell', 'never']

/** Minimum characters for the cross-app check (FlowTracker's default). */
const FLOW_MIN_CHARS = 40

const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])))

/**
 * @returns {{ id: string, what: string, text: string, example: string, on: boolean }[]}
 */
export function currentSafeguards(locale, config, grants) {
  const L = LOCALES[locale] ?? LOCALES.en
  const rules = L.records.rules
  const sep = L.list?.sep ?? ', '
  const never = Object.values(grants?.never ?? {}).map(a => a.name)
  const overrides = Object.entries(config.tiers ?? {}).map(([id, tier]) => `${id} → ${tier}`)
  const extraWatched = config.sensitiveApps ?? []
  const state = {
    plan: config.requirePlan !== false,
    highImpact: config.confirmHighImpact !== false,
    links: !config.allowLinkClicks,
    watching: config.supervision !== false,
    flow: config.flowCheck !== false,
    injection: config.injectionScan !== false,
    systemKeys: !config.allowSystemKeys,
    pace: (config.actionBudget ?? 0) > 0 || (config.loopRepeats ?? 0) > 0,
    shell: config.guardShell !== false,
  }
  const vars = {
    minutes: Math.round((config.supervisionMs ?? 0) / 60_000),
    chars: FLOW_MIN_CHARS,
    budget: config.actionBudget,
    repeats: config.loopRepeats,
  }
  return ORDER.map(id => {
    const r = rules[id]
    const on = state[id] ?? true
    let text = on ? r.on : r.off ?? r.on
    if (id === 'never') text = never.length ? fill(r.on, { list: never.join(sep) }) : r.empty
    if (id === 'terminals' && overrides.length) text += ` ${fill(r.overrides, { list: overrides.join(sep) })}`
    if (id === 'watching' && on && extraWatched.length) text += ` ${fill(r.extra, { list: extraWatched.join(sep) })}`
    return { id, what: r.what, text: fill(text, vars), example: r.example, on }
  })
}
