// dsh-cua-look — a look-and-feel companion for DeepSeek Harness's official Computer Use.
//
// It changes only how Computer Use looks and how you answer it: a floating approval card in front of the
// official one (with a recommended answer and shortcuts), and a progress card in a corner of the screen while
// Computer Use works. It registers no tools, is not a Computer Use provider, and answers approvals only with
// the official answers, so what Computer Use can do and how it asks stay exactly as the official plugin has them.
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Helper } from './helper.js'
import { normalizeLocale } from './i18n.js'
import { LiveView } from './live.js'
import { Prefs } from './prefs.js'
import { registerRoutes } from './routes.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const name = 'dsh-cua-look'

export const DEFAULTS = {
  /** Where the settings live. */
  dataDir: join(homedir(), '.dsh', 'cua-look'),
  /** The drawing-only native helper. */
  helperPath: join(ROOT, 'bin', 'look-helper'),
  /** Corner of the progress card: top-right | top-left | bottom-right | bottom-left. */
  miniCorner: 'top-right',
  /** Close the progress card after this long without any activity. */
  liveIdleMs: 5 * 60_000,
  /** 'auto' follows DSH's interface language; 'en' or 'zh-CN' pins one. */
  language: 'auto',
}

export function apply(ctx, userConfig = {}) {
  const base = { ...DEFAULTS, ...userConfig }
  const log = typeof ctx.logger === 'function' ? ctx.logger('cua-look') : (ctx.logger ?? console)
  if (process.platform !== 'darwin') { log.info?.('cua-look: the progress card is macOS only; the approval card still works'); }

  const prefs = new Prefs({ file: join(base.dataDir, 'settings.json'), log })
  // The settings page switches are read every time, so a change applies at once.
  const config = new Proxy(base, {
    get(target, key) {
      if (key === 'liveView') return target.liveView !== false && prefs.flag('card')
      if (key === 'foldHost') return target.foldHost !== false && prefs.flag('fold')
      return target[key]
    },
  })
  const pinned = normalizeLocale(base.language)
  const language = () => (pinned && pinned !== 'auto' ? pinned : prefs.appLocale() ?? 'auto')

  const helper = new Helper({ path: config.helperPath, log })
  const live = new LiveView({ ctx, helper, config, log, language })

  ctx.on('session/event', (session, event) => {
    try { live.onSessionEvent(session, event) } catch (error) { log.debug?.('cua-look: event', error) }
  })
  helper.on('event', (event) => { if (event.event === 'mini') void live.onPanel(event) })
  helper.on('lost', () => { void live.helperLost() })

  const mount = (connection) => {
    try { registerRoutes({ connection, live, prefs, log, language, dataDir: base.dataDir }) } catch (error) { log.warn?.('cua-look: routes unavailable', error) }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['connection'], (scope) => mount(scope.connection))
  else if (ctx.get?.('connection')?.fetch?.register) mount(ctx.get('connection'))

  ctx.effect(() => async () => {
    await live.exit('unloaded')
    helper.stop?.()
  }, 'cua-look: cleanup')
  log.info?.('cua-look: ready')
}
