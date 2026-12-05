// Shell commands that would operate or read the desktop outside computer use's permissions. Computer use
// guards apps with grants, tiers and blocks; a shell call to another GUI driver, AppleScript, screen capture
// or the clipboard would skip all of them, so DSH's tool guard refuses those calls.

/**
 * `name` run as a command: at the start, after ; & | ( ` { $( or a newline, after exec/sudo/env/xargs/nohup/time/eval,
 * or as the script of `sh -c` / `bash -lc` …; past any VAR=value, a leading backslash, quotes or a directory.
 */
const PREFIX = String.raw`(^|[;&|({\x60\n]\s*|\$\(\s*|\b(?:exec|sudo|env|xargs|nohup|time|command|builtin|eval)\s+(?:-\S+\s+)*|\b(?:sh|bash|zsh|dash|ksh|fish)\s+(?:-\w+\s+)*-\w*c\s+['"]?\s*)`
const cmd = (name) => new RegExp(String.raw`${PREFIX}(?:\w+=\S*\s+)*\\?['"]?(?:[^\s;&|'"]*/)?(?:${name})['"]?(?=$|[\s;&|)'"])`, 'i')

const RULES = [
  { re: cmd('cua-driver'), what: 'another GUI automation driver' },
  { re: /\bopen\b[^;&|\n]*CuaDriver/i, what: 'another GUI automation driver' },
  { re: cmd('osascript|osacompile'), what: 'AppleScript / JXA (osascript)' },
  { re: cmd('cliclick'), what: 'synthetic mouse and keyboard input (cliclick)' },
  { re: cmd('screencapture'), what: 'screen capture (screencapture)' },
  { re: /\b(ffmpeg|ffprobe)\b[^;&|\n]*\bavfoundation\b/i, what: 'screen or camera capture (ffmpeg avfoundation)' },
  { re: cmd('pbpaste'), what: 'reading the clipboard (pbpaste)' },
  { re: /(^|[;&|(\x60\n]\s*)(?:[^\s;&|]*\/)?shortcuts\s+run\b/i, what: 'running Shortcuts' },
  { re: cmd('automator'), what: 'Automator workflows' },
  { re: /\b(pyautogui|pynput|CGEventPost\w*|CGEventTapPostEvent|CGEventCreate(Mouse|Keyboard|ScrollWheel)Event\w*|AXUIElement(PerformAction|SetAttributeValue|CopyAttributeValue)|SCScreenshotManager|SCStream|CGWindowListCreateImage|CGDisplayCreateImage|NSAppleScript)\b/, what: 'synthetic input, accessibility control or screen capture from a script' },
]

/** Names of tools that run shell commands, and where their command text is. */
const SHELL_TOOLS = { bash: 'command', shell: 'command', exec_command: 'cmd', run_shell: 'command' }

/** @returns {{ what: string } | undefined} why a shell command is refused, if it is */
export function shellViolation(command) {
  const text = String(command ?? '')
  for (const rule of RULES) if (rule.re.test(text)) return { what: rule.what }
  return undefined
}

/** Tool names that only a desktop-automation server would offer (GUI automation drivers' tools, and generic "computer" tools). */
const DESKTOP_MCP_TOOLS = new Set([
  'get_window_state', 'invoke_menu', 'move_cursor', 'set_window_frame', 'agent_display', 'run_steps', 'verify_state',
  'health_report', 'drag_and_drop_session', 'computer', 'computer_use',
])

/**
 * An MCP tool (`mcp__<server>__<tool>`) that would drive the desktop: any tool of a server named like a known GUI automation driver,
 * or a distinctively desktop tool from any server. Servers in `allow` are trusted.
 * @returns {{ what: string } | undefined}
 */
export function mcpViolation(name, allow = []) {
  const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(String(name ?? ''))
  if (!m) return undefined
  const [, server, tool] = m
  if (allow.map(a => String(a).toLowerCase()).includes(server.toLowerCase())) return undefined
  if (/cua/i.test(server)) return { what: `another GUI automation driver (MCP server "${server}")` }
  if (DESKTOP_MCP_TOOLS.has(tool.toLowerCase())) return { what: `desktop control from MCP server "${server}" (${tool})` }
  return undefined
}

/**
 * Build a DSH tool guard. Returns a denial for shell calls that would drive the desktop.
 * @param {{ onDeny?: (execution: any, what: string) => void }} [options]
 */
export function createShellGuard({ onDeny, mcp = true, allowMcpServers = [] } = {}) {
  const deny = (execution, what) => {
    onDeny?.(execution, what)
    return {
      reason: `[DESKTOP_OUTSIDE_COMPUTER_USE] Blocked: this call uses ${what}, which would operate or read the user's desktop outside computer use's permissions. Use the computer-use tools (request_access, app_screenshot, app_click, …) instead.`,
      info: { name: 'ComputerUseGuard', code: 'DESKTOP_OUTSIDE_COMPUTER_USE', reason: what },
    }
  }
  return (execution) => {
    if (mcp) {
      const hit = mcpViolation(execution?.name, allowMcpServers)
      if (hit) return deny(execution, hit.what)
    }
    const field = SHELL_TOOLS[execution?.name]
    if (!field) return undefined
    let args = execution.arguments
    if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = { [field]: args } } }
    const hit = shellViolation(args?.[field])
    if (!hit) return undefined
    onDeny?.(execution, hit.what)
    return {
      reason: `[DESKTOP_OUTSIDE_COMPUTER_USE] Blocked: this command uses ${hit.what}, which would operate or read the user's desktop outside computer use's permissions. Use the computer-use tools (request_access, app_screenshot, app_click, …) instead; for the clipboard use read_clipboard / write_clipboard.`,
      info: { name: 'ComputerUseGuard', code: 'DESKTOP_OUTSIDE_COMPUTER_USE', reason: hit.what },
    }
  }
}
