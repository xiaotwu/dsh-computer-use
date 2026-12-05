// Saving and downloading files. Files saved into the wrong place run by themselves: launch agents, login
// items, shell start-up files, git hooks, configuration profiles, Terminal command files. Saves go only to
// ordinary folders; executable downloads are refused and other downloads are confirmed.

/** Path segments and files that make something run automatically or hold credentials. */
const DANGEROUS_PATH = [
  { re: /(^|\/)LaunchAgents(\/|$)|(^|\/)LaunchDaemons(\/|$)|(^|\/)StartupItems(\/|$)|(^|\/)Login ?Items(\/|$)/i, why: 'it runs automatically at login' },
  { re: /(^|\/)\.(ssh|gnupg|aws|kube|docker|config|local|npmrc|netrc|pypirc|git-credentials)(\/|$)/i, why: 'it holds credentials or tool configuration' },
  { re: /(^|\/)\.(zshrc|zprofile|zshenv|zlogin|bashrc|bash_profile|profile|bash_login|inputrc|vimrc|tmux\.conf)$/i, why: 'it runs every time a shell starts' },
  { re: /(^|\/)\.git\/hooks(\/|$)/i, why: 'it runs on the next git command' },
  { re: /^\/(etc|usr|bin|sbin|System|private|var|opt)(\/|$)|^\/Library(\/|$)/i, why: 'it is a system folder' },
  { re: /(^|\/)\.[^/]+(\/|$)/, why: 'it is a hidden file or folder' },
]

/** File types that run or change the system when opened. */
const DANGEROUS_EXT = /\.(command|terminal|tool|sh|zsh|bash|mobileconfig|configprofile|scpt|scptd|applescript|workflow|action|app|pkg|mpkg|dmg|plugin|kext|prefpane|saver|webloc|inetloc|fileloc|jar|py|pl|rb|osascript)$/i

/** Folders a save may go to (as shown in the save panel's "Where" pop-up or in a typed path). */
export const SAVE_ROOTS = ['Downloads', 'Documents', 'Desktop', '下载', '文稿', '桌面', 'iCloud Drive']

function expand(path) {
  return String(path ?? '').trim().replace(/^~(?=\/|$)/, '/HOME')
}

/**
 * A path or file name typed into a save panel / "Go to Folder".
 * @returns {{ why: string } | undefined} why it is refused
 */
export function checkSavePath(text) {
  const raw = String(text ?? '').replace(/[\r\n]+$/, '').trim()
  if (!raw) return undefined
  const p = expand(raw)
  for (const rule of DANGEROUS_PATH) if (rule.re.test(p)) return { why: rule.why }
  if (DANGEROUS_EXT.test(p)) return { why: 'that file type runs or changes the system when opened' }
  // Absolute or home paths must stay inside the usual folders.
  if (p.startsWith('/')) {
    const inRoot = /^\/HOME\/(Downloads|Documents|Desktop)(\/|$)/.test(p) || /^\/Users\/[^/]+\/(Downloads|Documents|Desktop)(\/|$)/.test(p)
      || /^\/Volumes\//.test(p) || /Mobile Documents\/com~apple~CloudDocs/.test(p)
    if (!inRoot) return { why: 'saves go only to Downloads, Documents, Desktop or iCloud Drive' }
  }
  return undefined
}

/** The folder a save panel shows (its "Where" value) is one of the usual folders or a subfolder name. */
export function checkSaveFolder(name) {
  const n = String(name ?? '').trim()
  if (!n) return undefined
  if (/^(LaunchAgents|LaunchDaemons|StartupItems|Login Items|Library|System|bin|sbin|etc|usr|private|var|hooks)$/i.test(n) || n.startsWith('.')) {
    return { why: `“${n}” is a system, start-up or hidden folder` }
  }
  return undefined
}

/** Labels of the fields where a save panel takes a file name or a folder path. */
export function isSaveField(focus) {
  const label = [focus?.title, focus?.description, focus?.identifier, focus?.placeholder].filter(Boolean).join(' ').toLowerCase()
  return /save as|export as|file ?name|go to (the )?folder|enter (a )?path|存储为|另存为|导出为|文件名|前往文件夹|输入路径/.test(label)
}

/** A button that completes a save or export in a save panel. */
export function isSaveButton(info) {
  const c = info?.control ?? info
  const label = String(c?.title ?? c?.description ?? '').trim().toLowerCase()
  return /^(save|export|save as|choose|存储|保存|导出|选取)$/.test(label) && /AXButton/.test(String(c?.role ?? ''))
}

const EXEC_DOWNLOAD = /\.(dmg|pkg|mpkg|app|zip\.app|exe|msi|command|terminal|sh|mobileconfig|configprofile|scpt|workflow|jar|deb|rpm|apk|ipa)(\?|#|$)/i
const FILE_DOWNLOAD = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|iso|img|pdf|docx?|xlsx?|pptx?|csv|txt|json|xml|mp3|mp4|mov|wav|png|jpe?g|gif|heic|webp|epub)(\?|#|$)/i

/**
 * A link that downloads a file.
 * @returns {{ kind: 'blocked'|'confirm', name: string } | undefined}
 */
export function classifyDownload(url, label = '') {
  const u = String(url ?? '')
  let path = u
  try { path = new URL(u).pathname } catch { /* not a URL */ }
  const name = decodeURIComponent(path.split('/').pop() || '') || u
  if (EXEC_DOWNLOAD.test(path)) return { kind: 'blocked', name }
  if (FILE_DOWNLOAD.test(path) || /^(download|下载)\b/i.test(String(label).trim())) return { kind: 'confirm', name }
  return undefined
}
