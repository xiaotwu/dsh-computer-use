// DeepSeek Harness Computer Use — Host plugin.
// Registers the computer-use tools (background app_* tools, full-screen tools, access tools)
// backed by the native macOS helper in bin/cu-helper.
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AuditLog, redact } from './audit.js'
import { Grants, sessionKey } from './grants.js'
import { registerRoutes } from './routes.js'
import { Prefs } from './prefs.js'
import { createShellGuard } from './shell-guard.js'
import { guidance } from './guidance.js'
import { Helper } from './helper.js'
import { normalizeLocale } from './i18n.js'
import { LiveView } from './live.js'
import { validate } from './schema.js'
import { createTools } from './tools.js'

export const name = 'dsh-computer-use'
export const inject = ['tools', 'systemPrompt']

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const DEFAULTS = {
  dataDir: join(homedir(), '.dsh', 'computer-use'),
  helperPath: join(ROOT, 'bin', 'cu-helper'),
  /** 'auto' asks the host whether the model sees images; 'never' always uses accessibility text. */
  imageMode: 'auto',
  imageFormat: 'jpeg',
  imageQuality: 0.82,
  maxImageEdge: 1456,
  maxImagePixels: 1_150_000,
  zoomMaxEdge: 1456,
  axElements: 80,
  settleMs: 350,
  batchDelayMs: 120,
  maxBatchImages: 3,
  dragSteps: 20,
  dragDurationMs: 400,
  showOverlay: true,
  hideHostWindows: true,
  fullScreenTools: true,
  /** While the agent operates the computer, hide DSH and show a floating mini chat over the live desktop. */
  liveView: true,
  miniCorner: 'top-right',
  /** Animate a cursor where background clicks and typing land. */
  ghostCursor: true,
  /** Bring the app being operated to the front once per turn so it can be watched. */
  raiseTarget: true,
  /** Leave the live view if the conversation shows no activity for this long (a turn that never ended). */
  liveIdleMs: 5 * 60_000,
  /** Allow system shortcuts (cmd+q, cmd+tab, lock screen…) without asking. */
  allowSystemKeys: false,
  /** Testing aid: let screenshots include the mini panel and ghost cursor (normally hidden from capture). */
  debugCapturable: false,
  /** Bundle id → 'read' | 'click' | 'full' | 'deny'. */
  tiers: {},
  /** Register even when another computer-use provider (such as DSH's built-in one) holds the slot. */
  coexist: false,
  timeoutMs: 30_000,
  /** How long an app stays held by the conversation that last operated it (others get APP_BUSY). */
  appHoldMs: 90_000,
  /** Full-screen control is given back after this long without a full-screen action. */
  fullControlIdleMs: 3 * 60_000,
  /** Under full-screen control, put the user's pointer back where it was after each click, drag or scroll. */
  restoreCursor: true,
  /** Let app_hover borrow the pointer for a moment on web pages (only while the user is idle). */
  borrowPointer: true,
  /** Allow clicking web links inside native apps (off: the model opens URLs with browser tools). */
  allowLinkClicks: false,
  /** Watch mode: acting in mail, chat, settings and finance apps needs the user present. */
  supervision: true,
  /** Seconds without keyboard / mouse input after which the user counts as away. */
  watchIdleSeconds: 180,
  /** How long an "I'm watching" answer lasts. */
  supervisionMs: 5 * 60_000,
  /** The first request_access of a conversation must carry a plan the user approves with the apps. */
  requirePlan: true,
  /** Language of everything the user sees: 'auto' (default) follows DSH's own interface language, else the
   *  language the user writes in. 'en' or 'zh-CN' pins one, for hosts without the settings page. */
  language: 'auto',
  /** Show simple confirmation cards in the live-view panel too, so they can be answered without switching to DSH. */
  askInPanel: true,
  /** Ask before text read in one app (40 characters or more) is typed or pasted into another. */
  flowCheck: true,
  /** Input actions per turn before the user is asked whether to go on (0: no limit). */
  actionBudget: 150,
  /** The same action this many times with the screen unchanged counts as stuck (0: off). */
  loopRepeats: 5,
  /** …or this many times in a row whatever the screen did (scrolling excepted). */
  loopHardRepeats: 12,
  /** Extra bundle ids to treat as sensitive. */
  sensitiveApps: [],
  /** Scan text read from apps for prompt injection; on a hit, warn and make high-impact actions ask every time. */
  injectionScan: true,
  /** Refuse shell commands that drive or read the desktop outside computer use (other GUI automation drivers, osascript, screencapture, pbpaste…). */
  guardShell: true,
  /** Also refuse desktop-automation MCP tools (a server named like a GUI automation driver, or tools such as get_window_state). */
  guardMcpDesktop: true,
  /** Ask the user before sending, deleting, submitting, paying, publishing or changing an account. */
  confirmHighImpact: true,
  /** MCP server names you trust to control the desktop anyway. */
  allowMcpServers: [],
}

/** Turn an internal tool into the shape the DSH tool registry takes. */
export function toHostTool(tool, log, audit, onBlocked) {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    // Consent cards wait for the user, who may take a while; everything else is bounded.
    // Any input tool may stop to ask the user (send, delete, data leaving an app, watch mode, keep going?), so
    // the limit leaves time to answer; every helper request has its own short timeout.
    timeoutMs: tool.timeoutMs ?? 30 * 60_000,
    output: {
      schema: {},
      render(_args, value) {
        const parts = [{ type: 'text', text: value?.text ?? '' }]
        for (const attachment of value?.images ?? []) parts.push({ type: 'image', attachment })
        return parts
      },
    },
    async execute(args, execution) {
      const violations = validate(tool.parameters, args ?? {})
      if (violations.length) throw new Error(`invalid arguments: ${violations.join('; ')}`)
      const started = Date.now()
      const entry = { session: sessionKey(execution), tool: tool.name, ...(args?.app ? { app: args.app } : {}), args: redact(tool.name, args) }
      try {
        const value = await tool.run(args ?? {}, execution)
        audit?.write({ ...entry, ...(value.target ? { target: value.target } : {}), ...(value.hit ? { hit: value.hit } : {}), ok: true, ms: Date.now() - started })
        log.debug?.(`computer-use: ${tool.name} ok`)
        // Keep only the parts the renderer needs; attachments are references, never raw bytes.
        return { text: value.text, ...(value.images?.length ? { images: value.images } : {}) }
      } catch (error) {
        const code = error?.code ? `[${error.code}] ` : ''
        audit?.write({ ...entry, ok: false, code: error?.code ?? 'ERROR', ms: Date.now() - started })
        if (error?.code) void onBlocked?.(entry.session, error.code)
        log.debug?.(`computer-use: ${tool.name} failed ${code}${error?.message}`)
        throw new Error(`${code}${error?.message ?? String(error)}`, { cause: error })
      }
    },
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Partial<typeof DEFAULTS>} userConfig
 */
export function apply(ctx, userConfig = {}) {
  const config = { ...DEFAULTS, ...userConfig }
  const log = typeof ctx.logger === 'function' ? ctx.logger('computer-use') : (ctx.logger ?? console)

  if (process.platform !== 'darwin') {
    log.warn?.('computer-use: only macOS is supported; no tools registered')
    return
  }

  // DSH allows one computer-use provider at a time (its built-in CUA uses the same slot).
  const registry = ctx.get?.('computerUse')
  if (registry?.register) {
    if (registry.providerName && !config.coexist) {
      log.warn?.(`computer-use: provider "${registry.providerName}" is already active. Turn off DSH's built-in Computer Use in Plugins to use dsh-computer-use, or set coexist: true.`)
      return
    }
    if (!registry.providerName) {
      try { ctx.effect(() => registry.register('dsh-computer-use'), 'dsh-computer-use: provider slot') }
      catch (error) { log.warn?.('computer-use: could not register as the computer-use provider', error) }
    }
  }

  const helper = new Helper({ path: config.helperPath, timeoutMs: config.timeoutMs, log, env: config.debugCapturable ? { CU_HELPER_CAPTURABLE: '1' } : {} })
  if (!helper.available()) log.warn?.(`computer-use: native helper missing at ${config.helperPath}; tools will report it`)
  const grants = new Grants({ file: join(config.dataDir, 'grants.json'), overrides: config.tiers, log })

  const prefs = new Prefs({ file: join(config.dataDir, 'settings.json'), log })
  const audit = new AuditLog({ file: join(config.dataDir, 'audit.jsonl'), log, enabled: () => prefs.history() })
  // Everything follows the language of DSH's own interface, as its settings page reports it; until it has, the
  // language the user writes in. (The `language` option can pin one, for hosts without that page.)
  const pinned = normalizeLocale(config.language)
  const language = () => (pinned && pinned !== 'auto' ? pinned : prefs.appLocale() ?? 'auto')
  const live = new LiveView({ ctx, helper, grants, config, log, language })
  let toolkit
  ctx.on('session/event', (session, event) => {
    try {
      live.onSessionEvent(session, event)
      if (event?.type === 'turn/end') toolkit?.endTurn(String(session?.id ?? ''))
      // What the user writes is theirs to have typed anywhere: it never counts as data moving between apps.
      if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
        const text = (event.data.content ?? []).filter(p => p?.type === 'text').map(p => p.text).join('\n')
        if (text) toolkit?.userText(String(session?.id ?? ''), text)
      }
    } catch (error) { log.debug?.('computer-use: live feed', error) }
  })

  // The helper crashed or was killed: its border and Esc monitor are gone, so full-screen control must end
  // too (a restarted helper would otherwise act with no border and no Esc), and DSH must come back.
  helper.on('lost', () => {
    const ended = grants.releaseAllFull('the native helper stopped')
    if (ended.length) log.warn?.('computer-use: full-screen control ended because the native helper stopped')
    audit.write({ session: 'system', tool: 'helper-lost', ok: false, code: 'HELPER_EXITED', released: ended })
    void live.helperLost()
  })

  helper.on('event', event => {
    if (event.event === 'abort') {
      const ended = grants.releaseAllFull('the user pressed Esc')
      if (ended.length) log.info?.('computer-use: the user pressed Esc; full-screen control ended')
      live.schedule()
    }
    if (event.event === 'mini') void live.onPanel(event)
  })

  toolkit = createTools({ ctx, helper, grants, config, log, live, audit, language, closeTabs: () => prefs.closeTabs(), learn: () => prefs.learn() })
  for (const tool of toolkit.tools) {
    if (tool.full && !config.fullScreenTools) continue
    ctx.tools.register(toHostTool(tool, log, audit, (session, code) => live.blocked(session, code)))
  }

  // The shell must not become a way around computer use's permissions.
  if (config.guardShell !== false && typeof ctx.tools.guard === 'function') {
    ctx.tools.guard(createShellGuard({
      mcp: config.guardMcpDesktop !== false,
      allowMcpServers: config.allowMcpServers ?? [],
      onDeny: (execution, what) => {
        const session = String(execution?.agent?.session?.id ?? execution?.agent?.id ?? 'global')
        audit.write({ session, tool: execution.name, ok: false, code: 'DESKTOP_OUTSIDE_COMPUTER_USE', reason: what })
        void live.blocked(session, 'DESKTOP_OUTSIDE_COMPUTER_USE')
      },
    }))
  }

  // Full-screen control is given back when unused.
  ctx.effect(() => {
    const timer = setInterval(() => {
      for (const session of toolkit.releaseIdleFullControl()) {
        log.info?.(`computer-use: full-screen control released after inactivity in ${session}`)
        audit.write({ session, tool: 'release_full_control', ok: true, reason: 'idle' })
        live.schedule()
      }
    }, Math.min(30_000, Math.max(100, config.fullControlIdleMs / 3)))
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'dsh-computer-use: full control idle release')

  // Settings → Computer Use (permissions, saved grants, stop, recent actions).
  // The connection service is optional (headless profiles have none): register once it is available.
  const mountRoutes = (connection) => {
    try { registerRoutes({ connection, helper, grants, live, audit, config, log, prefs }) }
    catch (error) { log.warn?.('computer-use: settings routes unavailable', error) }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['connection'], (scope) => mountRoutes(scope.connection))
  else if (ctx.get?.('connection')?.fetch?.register) mountRoutes(ctx.get('connection'))

  const order = typeof ctx.systemPrompt.getSectionOrder === 'function'
    ? (() => { try { return ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE') } catch { return undefined } })()
    : undefined
  ctx.systemPrompt.section({ name: 'computer-use:dsh-computer-use', ...(order === undefined ? {} : { order }), text: () => guidance(config) })

  ctx.effect(() => async () => {
    grants.releaseAllFull('plugin unloaded')
    await live.exit('unloaded')
    return helper.close()
  }, 'dsh-computer-use: helper')
}
