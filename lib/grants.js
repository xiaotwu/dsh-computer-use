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
    const saved = this.load()
    /** Apps the user always allows, and apps the user never allows (both from Settings or a card). */
    this.always = saved.always
    this.never = saved.never
  }

  load() {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      const map = (v) => (v && typeof v === 'object' ? v : {})
      return { always: map(data?.always), never: map(data?.never) }
    } catch { return { always: {}, never: {} } }
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ version: 1, always: this.always, never: this.never }, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  trySave() {
    try { this.save() } catch (error) { this.log.warn?.('computer-use: could not save grants', error) }
  }

  /** The app's tier, or why it can never be granted. An app the user never allows is refused first. */
  classify(app) {
    if (this.never[appKey(app)]) return { denied: 'you never allow it (Settings → Computer Use)' }
    return classify(app, this.overrides)
  }

  /** Settings: always allow an app, in every conversation. */
  allowAlways(app) {
    const key = appKey(app)
    delete this.never[key]
    const c = this.classify(app)
    if (!c.tier) throw new AccessError('APP_DENIED', `${app.name} cannot be allowed: ${c.denied}`)
    this.always[key] = { name: app.name, bundleId: app.bundleId, path: app.path }
    this.trySave()
  }

  /** Settings: never allow an app. Every grant of it ends now, in every conversation. */
  neverAllow(app) {
    const key = appKey(app)
    this.never[key] = { name: app.name, bundleId: app.bundleId, path: app.path }
    delete this.always[key]
    for (const map of this.sessions.values()) map.delete(key)
    this.trySave()
  }

  /** Settings: take an app off the never-allow list. */
  unblock(key) {
    if (!this.never[key]) return false
    delete this.never[key]
    this.trySave()
    return true
  }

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
      this.trySave()
    }
    let map = this.sessions.get(session)
    if (!map) this.sessions.set(session, map = new Map())
    const grant = { ...record, tier: tierOverride ?? c.tier, scope, ...(tierOverride ? { raised: true } : {}) }
    map.set(appKey(app), grant)
    return grant
  }

  /**
   * Take a grant back. Session '*' is the settings page revoking an "Always allow": the conversations that
   * chose it while running hold their own copy of it, which goes too.
   */
  revoke(session, app) {
    const key = appKey(app)
    if (session === '*') {
      for (const map of this.sessions.values()) if (map.get(key)?.scope === 'always') map.delete(key)
    } else {
      this.sessions.get(session)?.delete(key)
    }
    if (this.always[key]) {
      delete this.always[key]
      this.trySave()
    }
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

/**
 * A card's question id: its kind and the tool call it belongs to ("cu-access:call_12"). The client draws the
 * card inside that call's row in the conversation and answers it there.
 */
export const cardId = (kind, execution) => `cu-${kind}${execution?.callId ? `:${execution.callId}` : ''}`

/**
 * Mark the recommended option: its description becomes "Recommended: <why>" (the client shows it as the main
 * button with the recommended shortcut; a plain question card shows the text). `rec.pick` names a key of `labels`.
 * @param {{ pick: string, why: string, vars?: object } | undefined} rec  see recommend.js
 */
function recommended(locale, options, labels, rec) {
  const label = rec ? labels[rec.pick] : undefined
  if (label === undefined) return options
  const vars = Object.fromEntries(Object.entries(rec.vars ?? {}).map(([k, v]) => [k, Array.isArray(v) ? joined(locale, v) : v]))
  const why = t(locale, 'recommend.prefix', { why: t(locale, `recommend.${rec.why}`, vars) })
  return options.map(o => (o.label === label ? { ...o, description: why } : o))
}

/** One paragraph for cards that show a single line: lines joined, blank parts dropped. */
const oneLine = (...parts) => parts.flat().filter(Boolean).map(x => String(x).replace(/\s*\n+\s*/g, ' ').trim()).join(' ')

/**
 * A yes/no decision on DSH's approval card: it sits in the conversation with one-click buttons (Allow once /
 * Reject, Enter / Esc) and shows one line of text. While the live view is up the same choice also shows in the
 * floating panel with the full text and every option; whichever is answered first wins.
 * @param {{ tool: string, reason: string, line: string, title: string, text?: string, options: string[] }} card
 *   `options[0]` allows, the last one refuses; a middle option is offered in the panel only
 * @returns {Promise<string|undefined>} the option chosen, or undefined when DSH has no approval card here
 */
async function oneClick(ctx, execution, { tool, reason, line, title, text = '', options }) {
  // The question card keeps every option, and the plugin's client draws it in the conversation with one-click
  // buttons; DSH's approval card (allow once / reject) is the fallback where questions cannot be asked.
  if (ctx.get?.('userQuestions')?.ask) return undefined
  const approval = ctx.get?.('approval')
  if (!approval?.request || !execution.agent) return undefined
  const req = {
    agent: execution.agent, toolName: tool, callId: execution.callId, reason,
    // Shown as is: the text is already in the conversation's language.
    displayReason: { en: line, zh: line },
    signal: execution.signal,
  }
  const outcome = approval.requestWithPanel ? await approval.requestWithPanel(req, { title, text, options }) : await approval.request(req)
  if (outcome?.label !== undefined) return outcome.label
  if (outcome === 'allowed-once') return options[0]
  if (outcome === 'unavailable') return undefined // no one to answer the card here: fall back to a question
  return options.at(-1)
}

/** The plan block of a consent card: the steps (new ones marked), and apps outside the approved plan. */
function planText({ steps = [], added = [], offPlan = [], locale = 'en' } = {}) {
  const parts = []
  if (offPlan.length) parts.push(t(locale, 'cards.plan.offPlan', { apps: joined(locale, offPlan) }))
  if (steps.length) parts.push(`${t(locale, 'cards.plan.plan')}:\n${numbered(steps)}`)
  if (added.length && steps.length > added.length) parts.push(`${t(locale, 'cards.plan.added')}:\n${added.map(x => `+ ${x}`).join('\n')}`)
  return parts.join('\n\n')
}

/** The plan block on one line: apps outside the approved plan, then the numbered steps. */
function planLine({ steps = [], offPlan = [], locale = 'en' } = {}) {
  return oneLine(
    offPlan.length ? t(locale, 'cards.plan.offPlan', { apps: joined(locale, offPlan) }) : '',
    steps.length ? `${t(locale, 'cards.plan.plan')}: ${steps.map((x, n) => `${n + 1}. ${x}`).join(' ')}` : '',
  )
}

/** A changed plan with nothing else to ask for. @returns {'approve'|'reject'} */
export async function askForPlan(ctx, execution, plan) {
  const locale = plan.locale ?? 'en'
  const approve = t(locale, 'cards.plan.approve')
  const reject = t(locale, 'cards.plan.reject')
  const quick = await oneClick(ctx, execution, {
    tool: 'request_access', reason: 'computer use: changed plan', options: [approve, reject],
    title: t(locale, 'cards.plan.question'), text: planText(plan),
    line: oneLine(t(locale, 'cards.plan.question'), planLine(plan)),
  })
  if (quick !== undefined) return quick === approve ? 'approve' : 'reject'
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) return 'reject'
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{
        id: cardId('plan', execution), header: t(locale, 'cards.plan.header'), question: t(locale, 'cards.plan.question'), detail: planText(plan),
        options: recommended(locale, [{ label: approve }, { label: reject }], { approve, reject }, plan.recommend),
      }],
    })
    return selectedIn(result, cardId('plan', execution)).includes(approve) ? 'approve' : 'reject'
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
 * The access card's text, short: one line per app saying what it may do (with browser control: the sites),
 * the extras, the reason and the plan.
 */
function accessDetail(locale, apps, extras, sites, reason, plan, sensitive) {
  const tr = (key, vars) => t(locale, `cards.access.${key}`, vars)
  const used = new Set()
  const siteList = joined(locale, sites.map(site => {
    const k = sensitive(site)
    return k ? `${site} (${tr('siteSensitive', { kind: t(locale, `sites.kinds.${k.kind}`) })})` : site
  }))
  const browserControl = extras.includes('browserControl')
  const parts = []
  if (apps.length) {
    parts.push(apps.map(app => {
      const what = app.tier === 'read' && browserControl && sites.length ? tr('line.browser', { sites: siteList }) : tr(`tierShort.${app.tier}`)
      return `• ${optionLabel(app, used)} — ${what}`
    }).join('\n'))
  }
  const others = extras.filter(e => e !== 'browserControl' || !apps.some(a => a.tier === 'read'))
  if (browserControl && !apps.length && sites.length) parts.push(tr('line.sites', { sites: siteList }))
  if (others.length) parts.push(tr('line.also', { items: joined(locale, others.map(e => tr(`extras.${e}.label`))) }))
  if (reason) parts.push(tr('reason', { reason }))
  const planned = planText({ ...plan, locale })
  if (planned) parts.push(planned)
  return parts.join('\n')
}

/**
 * Ask the user for the requested apps, extras and sites on one card with one answer: allow for this
 * conversation, always allow, or deny. Everything listed is granted together or not at all. Uses DSH's
 * question card when available, else the generic tool approval (this conversation only).
 * @returns {Promise<{ allowed: object[], scope: 'session'|'always', extras: string[], sites: string[] }>}
 */
export async function askForApps(ctx, execution, apps, reason, extras = [], sites = [], sensitive = () => undefined, plan = {}, locale = plan.locale ?? 'en') {
  const tr = (key, vars) => t(locale, `cards.access.${key}`, vars)
  const shownSites = extras.includes('browserControl') ? sites : []
  const granted = { allowed: apps, scope: 'session', extras, sites: shownSites }
  const refused = { allowed: [], scope: 'session', extras: [], sites: [] }
  {
    // One line for DSH's approval card: the apps with what each may do, extras, sites, reason, plan.
    const used = new Set()
    const names = apps.map(app => `${optionLabel(app, used)} (${tr(`tierShort.${app.tier}`)})`)
    const extraNames = extras.filter(e => e !== 'browserControl').map(e => tr(`extras.${e}.label`))
    const siteList = shownSites.map(site => {
      const k = sensitive(site)
      return k ? `${site} (${tr('siteSensitive', { kind: t(locale, `sites.kinds.${k.kind}`) })})` : site
    })
    const who = names.length ? joined(locale, names) : joined(locale, extraNames)
    const allow = tr('allow'), always = tr('always'), deny = tr('deny')
    const line = oneLine(
      tr('question', { apps: who }),
      siteList.length ? tr('line.sites', { sites: joined(locale, siteList) }) : '',
      names.length && extraNames.length ? tr('line.also', { items: joined(locale, extraNames) }) : '',
      reason ? tr('reason', { reason }) : '',
      planLine({ ...plan, locale }),
    )
    const quick = await oneClick(ctx, execution, {
      tool: 'request_access', reason: `computer use: ${apps.map(a => `${a.name} (${a.tier})`).join(', ')}${reason ? ` — ${reason}` : ''}`,
      line, title: tr('question', { apps: who }), text: accessDetail(locale, apps, extras, shownSites, reason, plan, sensitive),
      // "Always" (apps only) fits the panel's middle button; DSH's card offers allow once / reject.
      options: apps.length ? [allow, always, deny] : [allow, deny],
    })
    if (quick !== undefined) return quick === allow ? granted : quick === always ? { ...granted, scope: 'always' } : refused
  }
  const questions = ctx.get?.('userQuestions')
  if (questions?.ask) {
    const used = new Set()
    const labelled = apps.map(app => ({ app, label: optionLabel(app, used) }))
    const names = [...labelled.map(x => x.label), ...(labelled.length ? [] : extras.map(e => tr(`extras.${e}.label`)))]
    const allow = tr('allow'), always = tr('always'), deny = tr('deny')
    // "Always" covers apps only: extras and sites stay with this conversation, so it is offered only with apps.
    const options = [{ label: allow, description: tr('allowDesc') }]
    if (labelled.length) options.push({ label: always, description: tr('alwaysDesc') })
    options.push({ label: deny })
    const marked = recommended(locale, options, { allow, always, deny }, plan.recommend)
    let result
    try {
      result = await questions.ask({
        agent: execution.agent,
        signal: execution.signal,
        questions: [{
          id: cardId('access', execution), header: tr('header'), question: tr('question', { apps: names.join(t(locale, 'list.sep')) }),
          detail: accessDetail(locale, apps, extras, shownSites, reason, plan, sensitive), options: marked,
        }],
      })
    } catch (error) {
      return questionFailed(error, { allowed: [], scope: 'session', extras: [], sites: [] },
        'Application access cannot be requested from a delegated task; ask the main task to call request_access.')
    }
    const picked = selectedIn(result, cardId('access', execution))
    const ok = picked.includes(allow) || picked.includes(always)
    return {
      allowed: ok ? apps : [],
      scope: picked.includes(always) ? 'always' : 'session',
      extras: ok ? extras : [],
      sites: ok ? shownSites : [],
    }
  }

  throw new AccessError('APPROVAL_UNAVAILABLE', 'No way to ask the user for application access in this composition.')
}

/** Ask for full-screen control. */
export async function askForFullControl(ctx, execution, reason, locale = 'en', rec) {
  const tr = (key, vars) => t(locale, `cards.full.${key}`, vars)
  const allow = tr('allow'), deny = tr('deny')
  const quick = await oneClick(ctx, execution, {
    tool: 'request_full_control', reason: `full-screen computer control${reason ? `: ${reason}` : ''}`, options: [allow, deny],
    title: tr('question'), text: `${reason ? `${tr('reason', { reason })}\n\n` : ''}${tr('detail')}`,
    line: reason ? tr('approvalReason', { reason }) : tr('approval'),
  })
  if (quick !== undefined) return quick === allow
  const questions = ctx.get?.('userQuestions')
  if (questions?.ask) {
    try {
      const result = await questions.ask({
        agent: execution.agent,
        signal: execution.signal,
        questions: [{
          id: cardId('full', execution), header: tr('header'), question: tr('question'),
          detail: `${reason ? `${tr('reason', { reason })}\n\n` : ''}${tr('detail')}`,
          options: recommended(locale, [{ label: allow }, { label: deny }], { allow, deny }, rec),
          intent: { kind: 'approval', approve: allow, reject: deny },
        }],
      })
      return selectedIn(result, cardId('full', execution)).includes(allow)
    } catch (error) {
      return questionFailed(error, false, 'Full-screen control cannot be requested from a delegated task.')
    }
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
  const question = tr('question', { app: action.app, what: action.what, label: action.label })
  const quick = await oneClick(ctx, execution, {
    tool: 'computer-use', reason: `${action.what}: ${action.label} in ${action.app}`,
    // DSH's card allows once; "for this conversation" is offered in the panel.
    options: action.onceOnly ? [once, deny] : [once, session, deny],
    title: question, text: detail,
    line: oneLine(
      action.warning ? tr('injection', { warning: action.warning }) : '',
      action.offPlan ? tr('offPlanLine') : '',
      question,
      action.note,
      action.target ? tr('window', { target: action.target }) : '',
    ),
  })
  if (quick !== undefined) return quick === once ? 'once' : quick === session ? 'session' : 'deny'
  const questions = ctx.get?.('userQuestions')
  if (questions?.ask) {
    try {
      const result = await questions.ask({
        agent: execution.agent,
        signal: execution.signal,
        questions: [{
          id: cardId('impact', execution), header: tr('header'),
          question,
          detail,
          options: recommended(locale, action.onceOnly ? [{ label: once }, { label: deny }] : [{ label: once }, { label: session }, { label: deny }], { once, session, deny }, action.recommend),
        }],
      })
      const chosen = selectedIn(result, cardId('impact', execution))
      return chosen.includes(once) ? 'once' : chosen.includes(session) ? 'session' : 'deny'
    } catch (error) {
      return questionFailed(error, 'deny', 'This action needs the user to confirm, which a delegated task cannot ask for; ask the main task to do it.')
    }
  }
  return 'deny'
}

/** Hand a step to the user on a DSH card. @returns {Promise<'done'|'cancel'>} */
export async function askForTakeover(ctx, execution, { app, instructions, locale = 'en' }) {
  const rec = { pick: 'done', why: 'done' }
  const tr = (key, vars) => t(locale, `cards.takeover.${key}`, vars)
  const done = tr('done')
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) throw new AccessError('APPROVAL_UNAVAILABLE', 'No way to hand this step to the user here; tell the user what to do and stop.')
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{ id: cardId('takeover', execution), header: tr('header'), question: tr('question', { app }), detail: `${instructions}\n\n${tr('note')}`, options: recommended(locale, [{ label: done }, { label: tr('cancel') }], { done }, rec) }],
    })
    return selectedIn(result, cardId('takeover', execution)).includes(done) ? 'done' : 'cancel'
  } catch (error) {
    return questionFailed(error, 'cancel', 'A delegated task cannot hand steps to the user; ask the main task to do it.')
  }
}

/** Ask the user to supervise actions in a sensitive app. @returns {'watch'|'stop'} */
export async function askForSupervision(ctx, execution, { app, kind, locale = 'en', minutes }) {
  const tr = (key, vars) => t(locale, `cards.watch.${key}`, vars)
  const yes = tr('yes'), no = tr('no')
  const quick = await oneClick(ctx, execution, {
    tool: 'computer-use', reason: `act in a sensitive app: ${app}`, options: [yes, no],
    title: tr('question', { app, kind }), text: tr('detail', { minutes }),
    line: oneLine(tr('question', { app, kind }), tr('allowLine')),
  })
  if (quick !== undefined) return quick === yes ? 'watch' : 'stop'
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) return 'stop'
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{ id: cardId('watch', execution), header: tr('header'), question: tr('question', { app, kind }), detail: tr('detail', { minutes }), options: recommended(locale, [{ label: yes }, { label: no }], { yes }, { pick: 'yes', why: 'watch' }) }],
    })
    return selectedIn(result, cardId('watch', execution)).includes(yes) ? 'watch' : 'stop'
  } catch (error) {
    return questionFailed(error, 'stop', 'A delegated task cannot act in a sensitive app; ask the main task to do it.')
  }
}

/** Ask whether a long or looping run should go on. @returns {'continue'|'stop'} */
export async function askForPace(ctx, execution, { kind, locale = 'en', count, repeats, app, budget }) {
  const tr = (key, vars) => t(locale, `cards.pace.${key}`, vars)
  const yes = tr('yes')
  const question = kind === 'budget' ? tr('budget', { count }) : app ? tr('loopIn', { repeats, app }) : tr('loop', { repeats })
  const detail = kind === 'budget' ? tr('budgetDetail', { n: budget }) : tr('loopDetail')
  const no = tr('no')
  const quick = await oneClick(ctx, execution, {
    tool: 'computer-use', reason: kind === 'budget' ? 'action limit reached' : 'repeating without progress', options: [yes, no],
    title: question, text: detail, line: oneLine(question, tr('allowLine')),
  })
  if (quick !== undefined) return quick === yes ? 'continue' : 'stop'
  const questions = ctx.get?.('userQuestions')
  if (!questions?.ask) return 'stop'
  try {
    const result = await questions.ask({
      agent: execution.agent, signal: execution.signal,
      questions: [{ id: cardId('pace', execution), header: tr('header'), question, detail, options: recommended(locale, [{ label: yes }, { label: no }], { yes, no }, kind === 'budget' ? { pick: 'yes', why: 'running' } : { pick: 'no', why: 'loop' }) }],
    })
    return selectedIn(result, cardId('pace', execution)).includes(yes) ? 'continue' : 'stop'
  } catch (error) {
    return questionFailed(error, 'stop', 'A delegated task has used up its actions; hand the rest back to the main task.')
  }
}
