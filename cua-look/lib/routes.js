// Routes for the page part of the plugin. They only change how things look: nothing here answers an
// approval or acts on an app (approvals are answered in the page, through DSH's own question channel).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { recommendAccess } from './recommend.js'
import { t as translate } from './i18n.js'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
}
async function body(request) { try { return await request.json() } catch { return {} } }

export function registerRoutes({ connection, live, prefs, log, language, dataDir }) {
  const route = (path, methods, handler) => connection.fetch.register({
    path: `/api/cua-look/${path}`,
    methods,
    requestBody: 'buffered',
    fetch: async (request) => {
      try { return json({ ok: true, ...(await handler(request)) }) } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  })

  route('state', ['GET'], async () => ({ flags: prefs.flags(), active: Boolean(live.active) }))

  // A short diagnostic record of what the page part did (loaded, recognised an approval, failed to draw), kept
  // in <dataDir>/diag.log, newest last and at most 200 lines. It never holds conversation content.
  const diagFile = join(dataDir, 'diag.log')
  route('diag', ['POST'], async (request) => {
    const { event, detail } = await body(request)
    if (typeof event !== 'string' || !/^[a-z-]{1,40}$/.test(event)) throw new Error('bad event')
    const line = `${new Date().toISOString()} ${event}${detail ? ` ${String(detail).replace(/\s+/g, ' ').slice(0, 300)}` : ''}\n`
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      appendFileSync(diagFile, line, { mode: 0o600 })
      const lines = readFileSync(diagFile, 'utf8').split('\n')
      if (lines.length > 240) writeFileSync(diagFile, lines.slice(-200).join('\n'), { mode: 0o600 })
    } catch (error) { log.debug?.('cua-look: diag', error) }
    return {}
  })

  route('setting', ['POST'], async (request) => {
    const { name, value } = await body(request)
    return { [name]: prefs.setFlag(name, value === true) }
  })

  route('app-locale', ['POST'], async (request) => ({ appLocale: prefs.setAppLocale((await body(request)).locale) ?? null }))

  // An approval card is waiting (app) or was answered (app: null) in a conversation.
  route('pending', ['POST'], async (request) => {
    const { sessionId, app, title, text, options } = await body(request)
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('missing sessionId')
    const clean = Array.isArray(options)
      ? options.filter(o => typeof o?.answer === 'string' && typeof o?.label === 'string').slice(0, 3).map(o => ({ answer: o.answer, label: o.label.slice(0, 40) }))
      : []
    await live.setPending(sessionId, typeof app === 'string' && app
      ? { app, title: String(title ?? '').slice(0, 200), text: String(text ?? '').slice(0, 600), options: clean }
      : null)
    return {}
  })

  // An answer the user picked in the progress card, for the page to give to the official question (once).
  route('decision', ['GET'], async (request) => {
    const sessionId = new URL(request.url, 'http://x/').searchParams.get('session') ?? ''
    return { answer: live.takeDecision(sessionId) ?? null }
  })

  // The recommended answer for an approval, judged from what the user wrote in that conversation.
  route('recommend', ['GET'], async (request) => {
    const q = new URL(request.url, 'http://x/').searchParams
    if (!prefs.flag('recommend')) return { recommend: null }
    const app = q.get('app') ?? ''
    const sessionId = q.get('session') ?? ''
    const r = recommendAccess({ userText: live.feed.get(sessionId)?.userText ?? '', apps: app ? [{ name: app }] : [] })
    const locale = live.locale(sessionId) ?? language()
    const why = translate(locale, `recommend.${r.why}`, { apps: (r.vars?.apps ?? []).join(translate(locale, 'list.sep')) })
    return { recommend: { pick: r.pick, why: translate(locale, 'recommend.prefix', { why }) } }
  })

  log.debug?.('cua-look: routes ready')
}
