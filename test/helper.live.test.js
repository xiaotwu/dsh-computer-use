// Read-only checks against the real native helper (no clicks or keys). Skipped off macOS or without a build.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Helper } from '../lib/helper.js'

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cu-helper')
const skip = process.platform !== 'darwin' || !existsSync(bin) ? 'needs macOS and bin/cu-helper' : false

test('live helper: discovery, windows, hit-testing, errors', { skip }, async () => {
  const helper = new Helper({ path: bin, log: { debug() {}, warn() {} } })
  try {
    assert.equal((await helper.request('ping')).pong, true)
    const { displays } = await helper.request('displays')
    assert.ok(displays.length >= 1 && displays.some(d => d.main))
    const finder = await helper.request('resolveApp', { app: 'finder' })
    assert.equal(finder.bundleId, 'com.apple.finder')
    const apps = await helper.request('listApps', {})
    assert.ok(apps.running.some(a => a.bundleId === 'com.apple.finder'))
    const { windows } = await helper.request('listWindows', {})
    assert.ok(Array.isArray(windows))
    const main = displays.find(d => d.main)
    const hit = await helper.request('windowAt', { x: main.frame.width / 2, y: main.frame.height / 2 })
    assert.ok(hit.desktop || hit.pid)
    await assert.rejects(helper.request('key', { keys: 'cmd+notakey' }), { code: 'BAD_ARGS' })
    await assert.rejects(helper.request('resolveApp', { app: 'zz-no-such-app-zz' }), { code: 'APP_NOT_FOUND' })
    await assert.rejects(helper.request('nope'), { code: 'UNKNOWN_METHOD' })
  } finally { await helper.close() }
})

test('live helper: window capture returns a downscaled image', { skip }, async (t) => {
  const helper = new Helper({ path: bin, log: { debug() {}, warn() {} } })
  try {
    const perms = await helper.request('permissions')
    if (!perms.screenRecording) { t.skip('Screen Recording not granted to this terminal'); return }
    const { windows } = await helper.request('listWindows', {})
    const target = windows.find(w => w.onScreen && w.frame.width > 200)
    if (!target) { t.skip('no on-screen window'); return }
    const shot = await helper.request('captureWindow', { windowId: target.id, maxEdge: 800, maxPixels: 400_000 })
    assert.equal(shot.mimeType, 'image/jpeg')
    assert.ok(Math.max(shot.width, shot.height) <= 800)
    assert.ok(shot.width * shot.height <= 400_000 + 2000)
    assert.ok(Buffer.from(shot.data, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8])), 'JPEG magic')
  } finally { await helper.close() }
})

test('live helper: cancelInput stops a long type mid-way, out of queue order', { skip }, async () => {
  const helper = new Helper({ path: bin, log: { debug() {}, warn() {} } })
  try {
    const { pid } = await helper.request('ping')
    // Typing into the helper's own (windowless) process is harmless and takes ~1.5 s for 2000 characters.
    const started = Date.now()
    const typing = helper.request('type', { text: 'x'.repeat(2000), pid }, { timeoutMs: 20_000 })
    await new Promise(r => setTimeout(r, 200))
    await helper.request('cancelInput')
    await assert.rejects(typing, { code: 'CANCELLED' })
    assert.ok(Date.now() - started < 1200, 'stopped well before the end')
  } finally { await helper.close() }
})

test('live helper: an element cannot be pressed under another app', { skip }, async (t) => {
  const helper = new Helper({ path: bin, log: { debug() {}, warn() {} } })
  try {
    const finder = await helper.request('resolveApp', { app: 'com.apple.finder' })
    const found = await helper.request('axFind', { pid: finder.pid, includeMenuBar: true, max: 3 }).catch(() => undefined)
    if (!found?.elements?.length) { t.skip('accessibility not available here'); return }
    await assert.rejects(helper.request('axPress', { element: found.elements[0].id, pid: finder.pid + 100000 }), { code: 'ELEMENT_OTHER_APP' })
  } finally { await helper.close() }
})
