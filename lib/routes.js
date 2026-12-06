// Authenticated routes behind Settings → Computer Use. Everything here acts on this computer only.
import { execFile } from 'node:child_process'
import { appKey } from './grants.js'
import { LOCALES } from './i18n.js'
import { openFile, writeHistory, writeSafeguards } from './records.js'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

async function body(request) {
  try { return await request.json() } catch { return {} }
}

/**
 * @param {{ connection: any, helper: any, grants: any, live: any, audit: any, config: any, log: any }} deps
 */
export function registerRoutes({ connection, helper, grants, live, audit, config, log, prefs }) {
  const locale = (value) => (value === 'zh-CN' ? 'zh-CN' : 'en')
  /** An app named by the settings page, checked against what is installed (never taken on trust). */
  const installed = async (ref) => {
    if (typeof ref !== 'string' || !ref) throw new Error('missing app')
    const app = await helper.request('resolveApp', { app: ref })
    if (!app?.name) throw new Error('app not found')
    return { name: app.name, bundleId: app.bundleId, path: app.path }
  }

  const route = (path, methods, handler) => connection.fetch.register({
    path: `/api/computer-use/${path}`,
    methods,
    requestBody: 'buffered',
    fetch: async (request) => {
      try { return json({ ok: true, ...(await handler(request)) }) } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  })

  route('state', ['GET'], async () => {
    const permissions = await helper.request('permissions', {}).catch(() => ({ accessibility: null, screenRecording: null }))
    const always = Object.entries(grants.always).map(([key, app]) => {
      const c = grants.classify(app)
      return { key, name: app.name, bundleId: app.bundleId, path: app.path, tier: c.tier ?? 'denied' }
    })
    const never = Object.entries(grants.never).map(([key, app]) => ({ key, name: app.name, bundleId: app.bundleId, path: app.path }))
    return {
      permissions,
      always,
      never,
      active: {
        live: live.active ? { sessionId: live.active.sessionId, watching: live.active.watching } : null,
        fullControl: [...grants.full.keys()],
      },
      language: prefs?.language() ?? 'en',
      closeTabs: prefs?.closeTabs() ?? false,
      history: prefs?.history() ?? true,
      learn: prefs?.learn() ?? true,
      config: {
        liveView: config.liveView !== false,
        ghostCursor: config.ghostCursor !== false,
        allowSystemKeys: Boolean(config.allowSystemKeys),
        allowLinkClicks: Boolean(config.allowLinkClicks),
        fullControlIdleMinutes: Math.round(config.fullControlIdleMs / 60_000),
        tiers: config.tiers ?? {},
      },
      dataDir: config.dataDir,
    }
  })

  route('language', ['POST'], async (request) => {
    const { language } = await body(request)
    const value = prefs.setLanguage(language)
    log.info?.(`computer-use: language set to ${value}`)
    return { language: value }
  })

  route('close-tabs', ['POST'], async (request) => {
    const { enabled } = await body(request)
    const value = prefs.setFlag('closeTabs', enabled === true)
    log.info?.(`computer-use: closing the agent's browser tabs after a task ${value ? 'on' : 'off'}`)
    return { closeTabs: value }
  })

  // Installed and running apps for the picker, with whether each can be allowed at all.
  route('apps', ['GET'], async () => {
    const r = await helper.request('listApps', { includeInstalled: true })
    const seen = new Set()
    const apps = []
    for (const a of [...(r.running ?? []), ...(r.installed ?? [])]) {
      const key = appKey(a)
      if (!key || seen.has(key) || /(^|\/)cu-helper$/.test(String(a.path ?? ''))) continue
      seen.add(key)
      const c = grants.classify(a)
      apps.push({ name: a.name, bundleId: a.bundleId, path: a.path, key, allowable: Boolean(c.tier) })
    }
    apps.sort((a, b) => a.name.localeCompare(b.name))
    return { apps }
  })

  route('allow', ['POST'], async (request) => {
    const app = await installed((await body(request)).app)
    grants.allowAlways(app)
    audit.write({ session: 'settings', tool: 'always-allow', app: app.name, ok: true })
    return {}
  })

  route('block', ['POST'], async (request) => {
    const app = await installed((await body(request)).app)
    grants.neverAllow(app)
    audit.write({ session: 'settings', tool: 'never-allow', app: app.name, ok: true })
    log.info?.(`computer-use: ${app.name} is never allowed`)
    return {}
  })

  route('unblock', ['POST'], async (request) => {
    const { key } = await body(request)
    if (typeof key !== 'string' || !grants.unblock(key)) throw new Error('unknown app')
    audit.write({ session: 'settings', tool: 'unblock', ok: true })
    return {}
  })

  // Safeguards and history are files in the data folder, opened with their default app.
  route('open-record', ['POST'], async (request) => {
    const { kind, language } = await body(request)
    const lang = locale(language)
    const path = kind === 'safeguards'
      ? writeSafeguards(config.dataDir, lang, { idleMinutes: Math.round(config.fullControlIdleMs / 60_000) })
      : kind === 'history' ? writeHistory(config.dataDir, lang, audit.tail(2000)) : undefined
    if (!path) throw new Error('kind must be safeguards or history')
    await openFile(path)
    return { path }
  })

  // The settings page reports DSH's own interface language, which "follow the app" uses.
  route('app-locale', ['POST'], async (request) => {
    const { locale: value } = await body(request)
    return { appLocale: prefs.setAppLocale(value) ?? null }
  })

  // The safeguards, with an example each, for the Safeguards tab.
  route('safeguards', ['GET'], async (request) => {
    const lang = locale(new URL(request.url, 'http://x/').searchParams.get('locale'))
    const r = LOCALES[lang].records
    return { rules: r.rules.map(([what, rule, example]) => ({ what, rule, example })), idleRelease: r.idleRelease.replace('{minutes}', String(Math.round(config.fullControlIdleMs / 60_000))) }
  })

  route('setting', ['POST'], async (request) => {
    const { name, value } = await body(request)
    const v = prefs.setFlag(name, value === true)
    log.info?.(`computer-use: ${name} ${v ? 'on' : 'off'}`)
    return { [name]: v }
  })

  route('clear-history', ['POST'], async () => {
    audit.clear()
    log.info?.('computer-use: history cleared')
    return {}
  })

  // App icons for the lists, as small PNGs; only for app bundles.
  const icons = new Map()
  route('icon', ['POST'], async (request) => {
    const { path } = await body(request)
    if (typeof path !== 'string' || !/\.app\/?$/.test(path)) throw new Error('not an app')
    if (!icons.has(path)) {
      const r = await helper.request('appIcon', { path, size: 64 })
      if (icons.size > 400) icons.clear()
      icons.set(path, r.data ?? '')
    }
    return { data: icons.get(path) }
  })

  // Reset a macOS permission of DSH (for when it shows as on but does not work), then open its settings page.
  route('reset-permission', ['POST'], async (request) => {
    const { kind } = await body(request)
    const service = kind === 'accessibility' ? 'Accessibility' : kind === 'screen' ? 'ScreenCapture' : undefined
    if (!service) throw new Error('kind must be accessibility or screen')
    const bundleId = process.env.__CFBundleIdentifier
    if (!bundleId) throw new Error('the app\'s bundle id is unknown')
    await new Promise((resolve, reject) => execFile('/usr/bin/tccutil', ['reset', service, bundleId], { timeout: 10_000 }, err => (err ? reject(err) : resolve())))
    audit.write({ session: 'settings', tool: 'reset-permission', ok: true, kind })
    return { permissions: await helper.request('permissions', { open: kind }) }
  })

  route('revoke', ['POST'], async (request) => {
    const { key } = await body(request)
    if (typeof key !== 'string' || !grants.always[key]) throw new Error('unknown grant')
    const app = grants.always[key]
    grants.revoke('*', app)
    for (const map of grants.sessions.values()) map.delete(appKey(app))
    audit.write({ session: 'settings', tool: 'revoke', app: app.name, ok: true })
    log.info?.(`computer-use: ${app.name} revoked from settings`)
    return {}
  })

  route('revoke-all', ['POST'], async () => {
    const names = Object.values(grants.always).map(a => a.name)
    for (const app of Object.values(grants.always)) grants.revoke('*', app)
    grants.sessions.clear()
    grants.extras.clear()
    audit.write({ session: 'settings', tool: 'revoke-all', ok: true, apps: names })
    return { revoked: names.length }
  })

  route('stop', ['POST'], async () => {
    // Stop everything now: input in flight, full-screen control, and the live view.
    await helper.request('cancelInput', {}).catch(() => {})
    const ended = grants.releaseAllFull('stopped from settings')
    await helper.request('overlay', { show: false }).catch(() => {})
    await live.exit('stopped from settings')
    audit.write({ session: 'settings', tool: 'stop', ok: true, fullControl: ended.length })
    return { stopped: true }
  })

  route('permissions', ['POST'], async (request) => {
    const { open } = await body(request)
    if (open !== 'accessibility' && open !== 'screen') throw new Error('open must be accessibility or screen')
    return { permissions: await helper.request('permissions', { open }) }
  })
}
