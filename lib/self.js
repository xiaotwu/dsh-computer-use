// The harness's own web interface. The harness serves its UI on a loopback port; driving that page from a
// browser would let the agent answer its own approval cards and change its own settings, which is why the
// harness app itself can never be controlled. Pages on a loopback port this process (or its parent) listens
// on are therefore refused like the app is.
import { execFile } from 'node:child_process'

/** Hosts that only ever reach this machine. */
export function isLoopback(host) {
  const h = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(h) || h === '::1' || h === '0.0.0.0'
}

/** The port a URL goes to, defaults included; undefined when it cannot be parsed. */
export function portOf(url) {
  try {
    const u = new URL(String(url))
    if (u.port) return Number(u.port)
    return u.protocol === 'https:' ? 443 : u.protocol === 'http:' ? 80 : undefined
  } catch { return undefined }
}

const CACHE_MS = 5000
let cached = { at: 0, ports: new Set() }

function listening(pids) {
  return new Promise(resolve => {
    execFile('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fn'], { timeout: 3000 }, (err, stdout) => {
      // lsof exits 1 when nothing matches; the output is still what it found.
      const ports = new Set()
      for (const line of String(stdout ?? '').split('\n')) {
        const m = /^n.*:(\d+)$/.exec(line)
        if (m) ports.add(Number(m[1]))
      }
      resolve(err && !ports.size && err.code !== 1 ? undefined : ports)
    })
  })
}

/**
 * TCP ports the harness listens on (this process and its parent).
 * @returns {Promise<Set<number> | undefined>} undefined when they cannot be read
 */
export async function ownPorts() {
  if (Date.now() - cached.at < CACHE_MS) return cached.ports
  const ports = await listening([process.pid, process.ppid].filter(p => p > 1))
  if (ports) cached = { at: Date.now(), ports }
  return ports
}

/**
 * Whether a URL points at the harness's own interface. A loopback address whose listeners cannot be read
 * counts as the harness: the check must not fail open.
 */
export async function isHarnessPage(url) {
  let host
  try { host = new URL(String(url)).hostname } catch { return false }
  if (!isLoopback(host)) return false
  const port = portOf(url)
  const ports = await ownPorts()
  if (!ports) return true
  return port !== undefined && ports.has(port)
}
