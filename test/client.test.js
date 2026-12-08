// Renders the page part's approval card with a mock official question, in a real React renderer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const React = require('react')
const TR = require('react-test-renderer')

function load({ decision = () => null } = {}) {
  const calls = []
  globalThis.document = { documentElement: { lang: 'zh-CN' }, baseURI: 'http://x/', createElement: () => ({ dataset: {}, remove() {} }), head: { append() {} } }
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
  globalThis.fetch = async (url, opts) => {
    const u = String(url).replace('http://x/api/cua-look/', '')
    calls.push({ path: u, body: opts?.body ? JSON.parse(opts.body) : undefined })
    const body = u.startsWith('recommend') ? { ok: true, recommend: { pick: 'allow', why: '推荐：你要求使用 Chess' } } : u.startsWith('decision') ? { ok: true, answer: decision() } : { ok: true }
    return { ok: true, status: 200, json: async () => body }
  }
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('\n') + 1, src.lastIndexOf('return module.exports}});'))
  const primitives = { Button: (p) => React.createElement('button', p), Switch: () => React.createElement('input') }
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', body)((m) => (m === 'react' ? React : m === 'react-dom' ? require('react-dom') : primitives), mod, mod.exports)
  const registered = {}
  mod.exports.apply({ effect() {}, inject() {}, slots: { inject: (name, fn) => fn(), register: (o, c) => { registered[o.name] = { o, c }; return () => {} } } })
  return { mod, calls, registered }
}

const question = (answers) => ({
  kind: 'question', key: 'k1', snapshot: () => ({ channel: 'ui', closed: false }), answer: async (a) => answers.push(a),
  questions: [{ id: 'cua-app-access', question: 'Allow computer use to launch if needed, read, capture, and control Chess?', detail: 'Details',
    intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny', always: 'Always allow', subject: { name: 'Chess' },
      display: { question: { en: 'Allow agent to control this application via computer use?', zh: '允许智能体通过电脑操作控制此应用？' } } } }],
})
const wait = (ms) => new Promise(r => setTimeout(r, ms))

test('client: the page part declares the services it uses, so DSH lets it register', () => {
  const { mod, registered } = load()
  assert.deepEqual(mod.exports.inject, ['slots', 'locale', 'shortcuts'])
  assert.ok(registered['conversation.composer'] && registered['settings.section'] && registered['settings.section.icon'])
  assert.equal(registered['conversation.composer'].o.priority, -2, 'in front of the official card (-1)')
  assert.equal(registered['settings.section.icon'].o.id, 'dsh-cua-look', 'list slots need an id')
})

test('client: the approval card draws once (no redraw loop), recommends, and answers with the official answer', async () => {
  const { calls, registered } = load()
  const answers = []
  const { o, c } = registered['conversation.composer']
  const matched = o.select({ sessionId: 's1', pendingInteraction: question(answers) })
  assert.ok(matched, 'the official approval question is recognised')
  assert.equal(o.select({ sessionId: 's1', pendingInteraction: { kind: 'question', questions: [{ id: 'other', intent: { kind: 'approval' } }] } }), null, 'other questions keep their card')
  let renders = 0
  const Probe = (p) => { renders++; return React.createElement(c, p) }
  let root
  await TR.act(async () => { root = TR.create(React.createElement(Probe, { matched })); await wait(50) })
  assert.ok(renders < 5, `drawn ${renders} times`)
  const text = JSON.stringify(root.toJSON())
  assert.ok(text.includes('dcl-ask-app') && text.includes('Chess'), 'the full card, with the app')
  assert.ok(text.includes('允许智能体通过电脑操作控制此应用？'), 'the official question, in the interface language')
  assert.ok(text.includes('推荐：你要求使用 Chess'))
  const pending = calls.filter(x => x.path === 'pending' && x.body.app).at(-1).body
  assert.deepEqual(pending.options.map(x => x.answer), ['Allow for this session', 'Always allow', 'Deny'], 'the progress card gets the official answers')
  await TR.act(async () => { root.root.findAll(n => n.type === 'button' && String(n.props.className).includes('primary'))[0].props.onClick(); await wait(10) })
  assert.deepEqual(answers, [{ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }])
  TR.act(() => root.unmount())
})

test('client: an answer picked in the progress card is given to the official question', async () => {
  let ready = false
  const { registered } = load({ decision: () => (ready ? 'Always allow' : null) })
  const answers = []
  const { o, c } = registered['conversation.composer']
  let root
  await TR.act(async () => { root = TR.create(React.createElement(c, { matched: o.select({ sessionId: 's1', pendingInteraction: question(answers) }) })); await wait(50) })
  ready = true
  await TR.act(async () => { await wait(600) })
  assert.deepEqual(answers, [{ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] }])
  TR.act(() => root.unmount())
})

test('client: in a real page the card is mounted in the conversation, after the running call; the input area only points at it', async () => {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM(`<!doctype html><html lang="zh-CN"><body>
    <div data-conversation-session="s1"><div data-chat-flow="">
      <div data-chat-flow-key="u1">user message</div>
      <div data-chat-flow-key="g1" id="group"><div data-step-process="true"><div data-step-process-body="true"><div data-chat-flow="">
        <div><div data-chat-call-id="c1">run_code 1</div></div>
        <div><div data-chat-call-id="c2">run_code 2</div></div>
      </div></div></div></div>
      <div data-chat-flow-key="thinking" id="thinking">Deep diving…</div>
    </div></div><div id="composer"></div></body></html>`)
  const saved = { document: globalThis.document, window: globalThis.window }
  const { registered } = load()
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  try {
    const ReactDOM = require('react-dom')
    const answers = []
    const { o, c } = registered['conversation.composer']
    const matched = o.select({ sessionId: 's1', pendingInteraction: question(answers) })
    const { act } = require('react-dom/test-utils')
    await act(async () => { ReactDOM.render(React.createElement(c, { matched }), dom.window.document.getElementById('composer')); await wait(80) })
    const doc = dom.window.document
    const inline = doc.querySelector('[data-cua-look-inline]')
    assert.ok(inline, 'mounted in the conversation')
    assert.equal(inline.previousElementSibling.id, 'group', 'in the conversation, right after the step group holding the running call')
    assert.equal(inline.closest('[data-step-process]'), null, 'not inside the collapsible group')
    assert.ok(inline.querySelector('[data-cua-look-card]'), 'the card itself is there')
    assert.match(doc.getElementById('composer').textContent, /请在上方对话中回答/, 'the input area only points at it')
    assert.equal(doc.getElementById('composer').querySelector('[data-cua-look-card]'), null)
    await act(async () => { ReactDOM.unmountComponentAtNode(doc.getElementById('composer')) })
    assert.equal(doc.querySelector('[data-cua-look-inline]'), null, 'removed once answered')
  } finally {
    globalThis.document = saved.document
    globalThis.window = saved.window
  }
})
