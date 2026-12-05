// Application grants and full-screen control, per conversation.
//
// - A session grant lasts until DSH restarts or the plugin reloads.
// - "Always allow" grants are written to <dataDir>/grants.json and apply to every conversation.
// - Full-screen control is never persisted: it is asked for per conversation and ends on Esc,
//   release_full_control or unload.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { t } from './i18n.js'
import { classify } from './tiers.js'

export class AccessError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

/** Stable key for an application: its bundle id, else its path, else its name. */
export function appKey(app) {
  return (app.bundleId || app.path || app.name || '').toLowerCase()
}

/** The conversation a tool call belongs to. */
export function sessionKey(execution) {
  const agent = execution?.agent
  return String(agent?.session?.id ?? agent?.sessionId ?? agent?.id ?? 'global')
}

export class Grants {
  /**
   * @param {{ file: string, overrides?: Record<string, string>, log?: object }} options
   */
  constructor(options) {
    this.file = options.file
    this.overrides = options.overrides ?? {}
    this.log = options.log ?? console
    /** @type {Map<string, Map<string, object>>} session → app key → grant */
    this.sessions = new Map()
    /** @type {Map<string, { since: number, abort: AbortController, displayId?: number }>} */
    this.full = new Map()
    /** @type {Map<string, Set<'clipboardRead'|'clipboardWrite'|'systemKeys'>>} conversation → extra permissions */
    this.extras = new Map()
    /** @type {Map<string, Set<string>>} conversation → sites approved for browser control */
    this.sites = new Map()
    this.always = this.load()
  }

  load() {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      return data && typeof data.always === 'object' ? data.always : {}
    } catch { return {} }
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ version: 1, always: this.always }, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  classify(app) { return classify(app, this.overrides) }

  /** Grants visible to one conversation: its own plus the persistent ones. */
  list(session) {
    const out = new Map()
    for (const [key, app] of Object.entries(this.always)) {
      const c = this.classify(app)
      if (c.tier) out.set(key, { ...app, tier: c.tier, scope: 'always' })
    }
    for (const [key, grant] of this.sessions.get(session) ?? []) out.set(key, grant)
    return [...out.values()]
  }

  /** Find a granted app by name, bundle id, path or key. */
  find(session, ref) {
    const r = String(ref ?? '').trim().toLowerCase()
    if (!r) return undefined
    const grants = this.list(session)
    return grants.find(g => appKey(g) === r)
      ?? grants.find(g => (g.bundleId ?? '').toLowerCase() === r)
      ?? grants.find(g => (g.name ?? '').toLowerCase() === r)
      ?? grants.find(g => (g.path ?? '').toLowerCase() === r)
  }

  /** The grant for an already-resolved application, if any. */
  granted(session, app) {
    const key = appKey(app)
    return this.list(session).find(g => appKey(g) === key)
  }

  grant(session, app, scope, tierOverride) {
    const c = this.classify(app)
    if (!c.tier) throw new AccessError('APP_DENIED', `${app.name} cannot be granted: ${c.denied}`)
    // A raised tier (full control of a browser) is only ever granted for one conversation.
    if (tierOverride) scope = 'session'
    const record = { name: app.name, bundleId: app.bundleId, path: app.path }
    if (scope === 'always') {
      this.always[appKey(app)] = record
      try { this.save() } catch (error) { this.log.warn?.('computer-use: could not save grants', error) }
    }
    let map = this.sessions.get(session)
    if (!map) this.sessions.set(session, map = new Map())
    const grant = { ...record, tier: tierOverride ?? c.tier, scope, ...(tierOverride ? { raised: true } : {}) }
    map.set(appKey(app), grant)
    return grant
  }

  revoke(session, app) {
    const key = appKey(app)
    this.sessions.get(session)?.delete(key)
    if (this.always[key]) { delete this.always[key]; this.save() }
  }

  // ---- extra permissions: clipboard and system shortcuts, never persisted ----

  hasExtra(session, name) { return Boolean(this.extras.get(session)?.has(name)) }

  sitesFor(session) { return [...(this.sites.get(session) ?? [])] }

  addSites(session, sites) {
    let set = this.sites.get(session)
    if (!set) this.sites.set(session, set = new Set())
    for (const s of sites) set.add(s)
  }

  grantExtra(session, name) {
    let set = this.extras.get(session)
    if (!set) this.extras.set(session, set = new Set())
    set.add(name)
  }

  // ---- full-screen control ----

  hasFull(session) { return this.full.has(session) }

  fullSignal(session) { return this.full.get(session)?.abort.signal }

  takeFull(session) {
    const existing = this.full.get(session)
    if (existing) return existing
    const entry = { since: Date.now(), abort: new AbortController() }
    this.full.set(session, entry)
    return entry
  }

  releaseFull(session, reason = 'released') {
    const entry = this.full.get(session)
    if (!entry) return false
    this.full.delete(session)
    entry.abort.abort(new AccessError('FULL_CONTROL_ENDED', `full-screen control ended (${reason})`))
    return true
  }

  releaseAllFull(reason) {
    const sessions = [...this.full.keys()]
    for (const s of sessions) this.releaseFull(s, reason)
    return sessions
  }
}

// ---- asking the user ----
// Every card takes the locale of the conversation (see i18n.js). Answers are matched against the labels the
// card was built with, so they work in any language.

const numbered = (steps) => steps.map((x, i) => `${i + 1}. ${x}`).join('\n')
const joined = (locale, items) => items.join(t(locale, 'list.sep'))

/** Turns a refusal of the question service into the right outcome. */
function questionFailed(error, cancelled, delegatedMessage) {
  if (error?.code === 'ASK_CANCELLED') return cancelled
  if (error?.code === 'DELEGATED_CALLER') throw new AccessError('APPROVAL_UNAVAILABLE', delegatedMessage)
  throw error
}

const selectedIn = (result, id) => result?.answers?.find(a => a.id === id)?.selected ?? []

/** The plan block of a consent card: the steps (new ones marked), and apps outside the approved plan. */
function planText({ steps = [], added = [], offPlan = [], locale = 'en' } = {}) {
  const parts = []
  if (offPlan.length) parts.push(t(locale, 'cards.plan.offPlan', { apps: joined(locale, offPlan) }))
  if (steps.length) parts.push(`${t(locale, 'cards.plan.plan')}:\n${numbered(steps)}`)
  if (added.length && steps.length > added.length) parts.push(`${t(locale, 'cards.plan.added')}:\n${added.map(x => `+ ${x}`).join('\n')}`)
  return parts.join('\n\n')
}

/** A changed plan with nothing else to ask for. @returns {'approve'|'reject'} */
export async function askForPlan(ctx, execution, plan) {
  const locale = plan.locale ?? 'en'
  const approve = t(locale, 'cards.plan.approve')
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) return 'reject'
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{
        id: 'cu-plan', header: t(locale, 'cards.plan.header'), question: t(locale, 'cards.plan.question'), detail: planText(plan),
        options: [{ label: approve }, { label: t(locale, 'cards.plan.reject') }],
      }],
    })
    return selectedIn(result, 'cu-plan').includes(approve) ? 'approve' : 'reject'
  } catch (error) {
    return questionFailed(error, 'reject', 'A delegated task cannot change the plan; ask the main task.')
  }
}

function optionLabel(app, used) {
  let label = app.name
  if (used.has(label)) label = `${app.name} (${app.bundleId ?? app.path})`
  used.add(label)
  return label
}

/** The extra permissions request_access can ask for, in the order they appear on the card. */
export const EXTRAS = ['clipboardRead', 'clipboardWrite', 'systemKeys', 'browserControl']

/**
 * Ask the user which of the requested apps to allow. Uses DSH's question card when available, else the
 * generic tool approval (which grants all or nothing for this conversation).
 * @returns {Promise<{ allowed: object[], scope: 'session'|'always', extras: string[], sites: string[] }>}
 */
export async function askForApps(ctx, execution, apps, reason, extras = [], sites = [], sensitive = () => undefined, plan = {}, locale = plan.locale ?? 'en') {
  const tr = (key, vars) => t(locale, `cards.access.${key}`, vars)
  const questions = ctx.get?.('userQuestions')
  if (questions?.ask) {
    const detail = [reason ? tr('reason', { reason }) : '', planText({ ...plan, locale })].filter(Boolean).join('\n\n') || undefined
    const used = new Set()
    const labelled = apps.map(app => ({ app, label: optionLabel(app, used) }))
    const extraOptions = extras.map(e => ({ key: e, ...tr(`extras.${e}`) }))
    const scopeSession = tr('scopeSession'), scopeAlways = tr('scopeAlways')
    let result
    try {
      result = await questions.ask({
        agent: execution.agent,
        signal: execution.signal,
        questions: [
          ...(labelled.length ? [{
            id: 'cu-apps', header: tr('header'), question: tr('question'), detail, multiSelect: true,
            options: labelled.map(({ app, label }) => ({ label, description: tr(`tiers.${app.tier}`) })),
          }] : []),
          ...(extras.length ? [{
            id: 'cu-extras', header: tr('extrasHeader'), question: tr('extrasQuestion'), multiSelect: true,
            options: extraOptions.map(({ label, description }) => ({ label, description })),
          }] : []),
          ...(extras.includes('browserControl') && sites.length ? [{
            id: 'cu-sites', header: tr('sitesHeader'), question: tr('sitesQuestion'), multiSelect: true,
            options: sites.map(site => {
              const s = sensitive(site)
              return { label: site, description: s ? tr('siteSensitive', { kind: t(locale, `sites.kinds.${s.kind}`) }) : tr('siteDefault') }
            }),
          }] : []),
          ...(labelled.length ? [{
            id: 'cu-scope', header: tr('scopeHeader'), question: tr('scopeQuestion'),
            options: [{ label: scopeSession, description: tr('scopeSessionDesc') }, { label: scopeAlways, description: tr('scopeAlwaysDesc') }],
          }] : []),
        ],
      })
    } catch (error) {
      return questionFailed(error, { allowed: [], scope: 'session', extras: [], sites: [] },
        'Application access cannot be requested from a delegated task; ask the main task to call request_access.')
    }
    const picked = new Set(selectedIn(result, 'cu-apps'))
    const extrasPicked = new Set(selectedIn(result, 'cu-extras'))
    const sitesPicked = new Set(selectedIn(result, 'cu-sites'))
    return {
      allowed: labelled.filter(({ label }) => picked.has(label)).map(({ app }) => app),
      scope: selectedIn(result, 'cu-scope').includes(scopeAlways) ? 'always' : 'session',
      extras: extraOptions.filter(o => extrasPicked.has(o.label)).map(o => o.key),
      sites: sites.filter(s => sitesPicked.has(s)),
    }
  }

  const approval = ctx.get?.('approval')
  if (approval?.request && execution.agent) {
    const names = apps.map(a => `${a.name} (${a.tier})`).join(', ')
    const text = (loc) => {
      const base = t(loc, 'cards.access.approval', { apps: names })
      return reason ? t(loc, 'cards.access.approvalReason', { text: base, reason }) : base
    }
    const outcome = await approval.request({
      agent: execution.agent,
      toolName: 'request_access',
      callId: execution.callId,
      reason: `computer use: ${names}${reason ? ` — ${reason}` : ''}`,
      displayReason: { en: text('en'), zh: text('zh-CN') },
      signal: execution.signal,
    })
    const ok = outcome === 'allowed-once'
    return { allowed: ok ? apps : [], scope: 'session', extras: ok ? extras : [], sites: ok ? sites : [] }
  }
  throw new AccessError('APPROVAL_UNAVAILABLE', 'No way to ask the user for application access in this composition.')
}

/** Ask for full-screen control. */
export async function askForFullControl(ctx, execution, reason, locale = 'en') {
  const tr = (key, vars) => t(locale, `cards.full.${key}`, vars)
  const allow = tr('allow'), deny = tr('deny')
  const questions = ctx.get?.('userQuestions')
  if (questions?.ask) {
    try {
      const result = await questions.ask({
        agent: execution.agent,
        signal: execution.signal,
        questions: [{
          id: 'cu-full', header: tr('header'), question: tr('question'),
          detail: `${reason ? `${tr('reason', { reason })}\n\n` : ''}${tr('detail')}`,
          options: [{ label: allow }, { label: deny }],
          intent: { kind: 'approval', approve: allow, reject: deny },
        }],
      })
      return selectedIn(result, 'cu-full').includes(allow)
    } catch (error) {
      return questionFailed(error, false, 'Full-screen control cannot be requested from a delegated task.')
    }
  }
  const approval = ctx.get?.('approval')
  if (approval?.request && execution.agent) {
    const text = (loc) => (reason ? t(loc, 'cards.full.approvalReason', { reason }) : t(loc, 'cards.full.approval'))
    const outcome = await approval.request({
      agent: execution.agent,
      toolName: 'request_full_control',
      callId: execution.callId,
      reason: `full-screen computer control${reason ? `: ${reason}` : ''}`,
      displayReason: { en: text('en'), zh: text('zh-CN') },
      signal: execution.signal,
    })
    return outcome === 'allowed-once'
  }
  throw new AccessError('APPROVAL_UNAVAILABLE', 'No way to ask the user for full-screen control in this composition.')
}

/**
 * Ask before a high-impact action. @returns {'once'|'session'|'deny'}
 * @param {{ app: string, what: string, label: string, target?: string, locale?: string, onceOnly?: boolean,
 *   warning?: string, offPlan?: string[], note?: string }} action  `what` and `note` are already in `locale`
 */
export async function askForImpact(ctx, execution, action) {
  const locale = action.locale ?? 'en'
  const tr = (key, vars) => t(locale, `cards.impact.${key}`, vars)
  const once = tr('once'), session = tr('session'), deny = tr('deny')
  const detail = [
    action.note,
    action.target ? tr('window', { target: action.target }) : '',
    action.warning ? tr('injection', { warning: action.warning }) : '',
    action.offPlan ? tr('offPlan', { steps: numbered(action.offPlan) }) : '',
    tr('footer'),
  ].filter(Boolean).join('\n\n')
  const questions = ctx.get?.('userQuestions')
  if (questions?.ask) {
    try {
      const result = await questions.ask({
        agent: execution.agent,
        signal: execution.signal,
        questions: [{
          id: 'cu-impact', header: tr('header'),
          question: tr('question', { app: action.app, what: action.what, label: action.label }),
          detail,
          options: action.onceOnly ? [{ label: once }, { label: deny }] : [{ label: once }, { label: session }, { label: deny }],
        }],
      })
      const chosen = selectedIn(result, 'cu-impact')
      return chosen.includes(once) ? 'once' : chosen.includes(session) ? 'session' : 'deny'
    } catch (error) {
      return questionFailed(error, 'deny', 'This action needs the user to confirm, which a delegated task cannot ask for; ask the main task to do it.')
    }
  }
  const approval = ctx.get?.('approval')
  if (approval?.request && execution.agent) {
    const text = (loc) => t(loc, 'cards.impact.question', { app: action.app, what: action.what, label: action.label })
    const outcome = await approval.request({
      agent: execution.agent, toolName: 'computer-use', callId: execution.callId,
      reason: `${action.what}: ${action.label} in ${action.app}`,
      displayReason: { en: text('en'), zh: text('zh-CN') },
      signal: execution.signal,
    })
    return outcome === 'allowed-once' ? 'once' : 'deny'
  }
  return 'deny'
}

/** Hand a step to the user on a DSH card. @returns {Promise<'done'|'cancel'>} */
export async function askForTakeover(ctx, execution, { app, instructions, locale = 'en' }) {
  const tr = (key, vars) => t(locale, `cards.takeover.${key}`, vars)
  const done = tr('done')
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) throw new AccessError('APPROVAL_UNAVAILABLE', 'No way to hand this step to the user here; tell the user what to do and stop.')
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{ id: 'cu-takeover', header: tr('header'), question: tr('question', { app }), detail: `${instructions}\n\n${tr('note')}`, options: [{ label: done }, { label: tr('cancel') }] }],
    })
    return selectedIn(result, 'cu-takeover').includes(done) ? 'done' : 'cancel'
  } catch (error) {
    return questionFailed(error, 'cancel', 'A delegated task cannot hand steps to the user; ask the main task to do it.')
  }
}

/** Ask the user to supervise actions in a sensitive app. @returns {'watch'|'stop'} */
export async function askForSupervision(ctx, execution, { app, kind, locale = 'en', minutes }) {
  const tr = (key, vars) => t(locale, `cards.watch.${key}`, vars)
  const yes = tr('yes')
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) return 'stop'
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{ id: 'cu-watch', header: tr('header'), question: tr('question', { app, kind }), detail: tr('detail', { minutes }), options: [{ label: yes }, { label: tr('no') }] }],
    })
    return selectedIn(result, 'cu-watch').includes(yes) ? 'watch' : 'stop'
  } catch (error) {
    return questionFailed(error, 'stop', 'A delegated task cannot act in a sensitive app; ask the main task to do it.')
  }
}

/** Ask whether a long or looping run should go on. @returns {'continue'|'stop'} */
export async function askForPace(ctx, execution, { kind, locale = 'en', count, repeats, app, budget }) {
  const tr = (key, vars) => t(locale, `cards.pace.${key}`, vars)
  const yes = tr('yes')
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) return 'stop'
  const question = kind === 'budget' ? tr('budget', { count }) : app ? tr('loopIn', { repeats, app }) : tr('loop', { repeats })
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{ id: 'cu-pace', header: tr('header'), question, detail: kind === 'budget' ? tr('budgetDetail', { n: budget }) : tr('loopDetail'), options: [{ label: yes }, { label: tr('no') }] }],
    })
    return selectedIn(result, 'cu-pace').includes(yes) ? 'continue' : 'stop'
  } catch (error) {
    return questionFailed(error, 'stop', 'A delegated task has used up its actions; hand the rest back to the main task.')
  }
}
