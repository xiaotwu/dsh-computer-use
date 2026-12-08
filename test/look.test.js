import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describeAction, keycaps, Names } from '../lib/steps.js'
import { SessionFeed } from '../lib/feed.js'
import { LiveView, HOST_BUNDLE_ID } from '../lib/live.js'
import { recommendAccess } from '../lib/recommend.js'

const dispatchStart = (subCallId, method, params) => ({ type: 'tool/ptc-dispatch-start', data: { subCallId, name: 'cua', arguments: { method, params } } })
const dispatchEnd = (subCallId, method, params, result, isError = false) => ({ type: 'tool/ptc-dispatch', data: { subCallId, name: 'cua', arguments: { method, params }, isError, content: [{ type: 'text', text: JSON.stringify(result) }] } })

test('steps: official actions read as short lines, with app and control names learned from results', () => {
  const n = new Names()
  n.learn('getApp', {}, JSON.stringify({ appHandle: 'h1', name: 'Chess' }))
  n.learn('getState', {}, JSON.stringify({ tree: '- [7] AXButton "New Game" actions=["Press"]' }))
  assert.equal(describeAction('getApp', { selector: 'com.apple.Chess' }, 'en', n), 'Select com.apple.Chess')
  assert.equal(describeAction('show', { appHandle: 'h1' }, 'zh-CN', n), '显示 Chess')
  assert.equal(describeAction('click', { appHandle: 'h1', elementId: '7' }, 'en', n), 'Click “New Game”')
  assert.equal(describeAction('invoke', { appHandle: 'h1', elementId: '7' }, 'zh-CN', n), '按下“New Game”')
  assert.equal(describeAction('scroll', { appHandle: 'h1', direction: 'up' }, 'zh-CN', n), '在 Chess 中向上滚动')
  assert.equal(describeAction('sendKeyEvent', { key: 'a', direction: 'up' }, 'en', n), undefined, 'key releases are not steps')
  assert.equal(keycaps('s', ['cmd', 'shift']), '⇧⌘S')
  assert.equal(describeAction('somethingNew', {}, 'en', n), 'Computer use: somethingNew')
})

test('feed: program dispatches and direct calls become steps; only the user\'s own words are kept', () => {
  const f = new SessionFeed()
  f.apply('s1', { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '用电脑操作打开国际象棋' }] } })
  f.apply('s1', { type: 'user/message', data: { source: { kind: 'context' }, content: [{ type: 'text', text: 'injected context' }] } })
  f.apply('s1', { type: 'turn/start', data: {} })
  assert.equal(f.apply('s1', dispatchStart('a', 'getApp', { selector: 'com.apple.Chess' })), 'action')
  f.apply('s1', dispatchEnd('a', 'getApp', { selector: 'com.apple.Chess' }, { appHandle: 'h1', name: 'Chess' }))
  assert.equal(f.apply('s1', { type: 'tool/ptc-dispatch-start', data: { subCallId: 'b', name: 'bash', arguments: {} } }), undefined, 'other tools are not Computer Use')
  assert.equal(f.apply('s1', { type: 'tool/call', data: { callId: 'c', name: 'cua', arguments: JSON.stringify({ method: 'click', params: { appHandle: 'h1' } }) } }), 'action')
  f.apply('s1', { type: 'tool/result', data: { message: { toolCallId: 'c', isError: true, content: [] } } })
  const s = f.get('s1')
  assert.deepEqual(s.steps.map(x => [x.method, x.status]), [['getApp', 'done'], ['click', 'error']])
  assert.equal(s.names.app({ appHandle: 'h1' }), 'Chess')
  assert.match(s.userText, /国际象棋/)
  assert.equal(s.userText.includes('injected'), false)
  assert.equal(f.apply('s1', { type: 'turn/end', data: {} }), 'turn-end')
})

test('recommend: an app is recommended when the user named it, in English or Chinese', () => {
  assert.equal(recommendAccess({ userText: 'open Chess', apps: [{ name: 'Chess' }] }).pick, 'allow')
  assert.equal(recommendAccess({ userText: '用国际象棋下一盘', apps: [{ name: 'Chess' }] }).pick, 'allow')
  assert.equal(recommendAccess({ userText: '打开计算器', apps: [{ name: 'Chess' }] }).pick, 'deny')
})

function fakeHelper() {
  const calls = []
  return {
    calls,
    front: { bundleId: HOST_BUNDLE_ID },
    async request(method, params) { calls.push({ method, params }); return method === 'frontmost' ? this.front : {} },
    on() {},
  }
}
const settle = () => new Promise(r => setTimeout(r, 200))

test('progress card: opens on the first official action, waits for approvals in DSH, closes when the turn ends', async () => {
  const helper = fakeHelper()
  const cancelled = []
  const ctx = { get: (name) => (name === 'sessionController' ? { cancel: async (r) => cancelled.push(r), prompt: async () => {} } : undefined) }
  const live = new LiveView({ ctx, helper, config: { liveIdleMs: 60_000 }, log: {}, language: () => 'zh-CN' })
  const session = { id: 's1' }
  live.onSessionEvent(session, { type: 'turn/start', data: {} })
  live.onSessionEvent(session, { type: 'session/title', data: { title: '打开国际象棋' } })
  assert.equal(helper.calls.some(c => c.method === 'liveEnter'), false, 'nothing until Computer Use acts')
  live.onSessionEvent(session, dispatchStart('a', 'getApp', { selector: 'com.apple.Chess' }))
  await settle()
  const enter = helper.calls.find(c => c.method === 'liveEnter')
  assert.ok(enter, 'the card opens')
  assert.equal(enter.params.title, '打开国际象棋')
  assert.equal(enter.params.quiet, false, 'you were looking at DSH: it folds into the card')

  // An approval waits: the card offers the official answers, and DSH stays folded.
  const options = [{ answer: 'Allow for this session', label: '在这个对话中允许' }, { answer: 'Always allow', label: '始终允许' }, { answer: 'Deny', label: '拒绝' }]
  const shown = helper.calls.filter(c => c.method === 'appVisibility').length
  await live.setPending('s1', { app: 'Chess', title: '允许使用 Chess？', text: '推荐：你要求使用 Chess', options })
  await settle()
  assert.equal(helper.calls.filter(c => c.method === 'appVisibility').length, shown, 'answerable in the card: DSH stays folded')
  const asking = helper.calls.filter(c => c.method === 'mini').at(-1).params
  assert.deepEqual([asking.takeover.done, asking.takeover.middle, asking.takeover.cancel], ['在这个对话中允许', '始终允许', '拒绝'])
  assert.equal(asking.state, 'needs-input')
  await live.onPanel({ action: 'takeover-middle' })
  assert.equal(live.takeDecision('s1'), 'Always allow', 'the official answer goes to the page')
  assert.equal(live.takeDecision('s1'), undefined, 'handed over once')
  await live.setPending('s1', null)

  // An approval the card cannot offer (one answer only) brings DSH back instead.
  await live.setPending('s1', { app: 'Chess', options: [{ answer: 'OK', label: 'OK' }] })
  assert.deepEqual(helper.calls.filter(c => c.method === 'appVisibility').at(-1).params, { bundleId: HOST_BUNDLE_ID, hide: false, activate: true })
  await live.setPending('s1', null)
  assert.equal(helper.calls.filter(c => c.method === 'appVisibility').at(-1).params.hide, true, 'answered: back into the card')

  live.onSessionEvent(session, dispatchEnd('a', 'getApp', { selector: 'com.apple.Chess' }, { appHandle: 'h1', name: 'Chess' }))
  live.onSessionEvent(session, dispatchStart('b', 'pressKey', { appHandle: 'h1', key: 'n', modifiers: ['cmd'] }))
  await settle()
  assert.equal(helper.calls.find(c => c.method === 'effect')?.params.text, '⌘N', 'keys show as keycaps')
  const state = helper.calls.filter(c => c.method === 'mini').at(-1).params
  assert.deepEqual(state.steps.map(x => x.label), ['选中 com.apple.Chess', '按 ⌘N'])

  await live.onPanel({ action: 'stop' })
  assert.deepEqual(cancelled, [{ sessionId: 's1' }], 'Stop uses DSH\'s own conversation control')
  assert.equal(live.active, undefined)
  assert.ok(helper.calls.some(c => c.method === 'liveExit'))
})

test('progress card: stays quiet when you were in another app, and can be turned off', async () => {
  const helper = fakeHelper()
  helper.front = { bundleId: 'com.example.other' }
  const live = new LiveView({ ctx: {}, helper, config: { liveIdleMs: 60_000 }, log: {}, language: () => 'en' })
  live.onSessionEvent({ id: 's2' }, { type: 'turn/start', data: {} })
  live.onSessionEvent({ id: 's2' }, dispatchStart('a', 'screenshot', {}))
  await settle()
  assert.equal(helper.calls.find(c => c.method === 'liveEnter').params.quiet, true)

  const off = fakeHelper()
  const quiet = new LiveView({ ctx: {}, helper: off, config: { liveView: false }, log: {}, language: () => 'en' })
  quiet.onSessionEvent({ id: 's3' }, { type: 'turn/start', data: {} })
  quiet.onSessionEvent({ id: 's3' }, dispatchStart('a', 'screenshot', {}))
  await settle()
  assert.equal(off.calls.length, 0)
})

test('the plugin registers no tools and does not touch the Computer Use provider', async () => {
  const { apply } = await import('../lib/index.js')
  const touched = []
  const routes = new Map()
  const ctx = {
    logger: () => ({}),
    on() {},
    effect() {},
    inject(names, fn) { fn({ connection: { fetch: { register: (r) => routes.set(r.path, r) } } }) },
    get: (name) => { touched.push(name); return undefined },
    tools: new Proxy({}, { get: (_, key) => { touched.push(`tools.${String(key)}`); return () => {} } }),
    systemPrompt: new Proxy({}, { get: (_, key) => { touched.push(`systemPrompt.${String(key)}`); return () => {} } }),
  }
  apply(ctx, { dataDir: mkdtempSync(join(tmpdir(), 'cua-look-')), helperPath: '/nonexistent' })
  assert.deepEqual(touched.filter(x => x.startsWith('tools.') || x.startsWith('systemPrompt.') || x === 'computerUse'), [])
  assert.deepEqual([...routes.keys()].sort(), ['/api/cua-look/app-locale', '/api/cua-look/decision', '/api/cua-look/diag', '/api/cua-look/pending', '/api/cua-look/recommend', '/api/cua-look/setting', '/api/cua-look/state'])

  const call = async (path, payload) => {
    const r = routes.get(`/api/cua-look/${path.split('?')[0]}`)
    const url = `http://x/api/cua-look/${path}`
    return (await r.fetch(payload === undefined ? new Request(url) : new Request(url, { method: 'POST', body: JSON.stringify(payload) }))).json()
  }
  assert.deepEqual((await call('state')).flags, { card: true, fold: true, recommend: true })
  assert.equal((await call('decision?session=s9')).answer, null, 'no answer unless one was picked in the card')
  await call('diag', { event: 'matched', detail: 'cua-app-access session=yes' })
  assert.equal((await call('diag', { event: 'Bad Event!', detail: 'x' })).ok, false, 'only plain event names')
  assert.equal((await call('setting', { name: 'fold', value: false })).fold, false)
  assert.equal((await call('setting', { name: 'tools', value: true })).ok, false, 'only the look settings exist')
  assert.equal((await call('recommend?session=s9&app=Chess')).recommend.pick, 'deny', 'nothing was asked in that conversation')
  await call('setting', { name: 'recommend', value: false })
  assert.equal((await call('recommend?session=s9&app=Chess')).recommend, null)
})
