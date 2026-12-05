import test from 'node:test'
import assert from 'node:assert/strict'
import { asksFor, mentionsApp, mentionsSite, recommendAccess, recommendImpact } from '../lib/recommend.js'

const chrome = { name: 'Google Chrome', bundleId: 'com.google.Chrome' }
const notes = { name: 'Notes', bundleId: 'com.apple.Notes' }

test('recommend: apps and sites are matched against what the user wrote, in English or Chinese', () => {
  assert.equal(mentionsApp('Read what is open in Chrome', chrome), true, 'a significant word of the name')
  assert.equal(mentionsApp('帮我在备忘录里写一条笔记', notes), true, 'a common Chinese name')
  assert.equal(mentionsApp('summarize the table', notes), false)
  assert.equal(mentionsSite('open https://the-internet.herokuapp.com/checkboxes', 'the-internet.herokuapp.com'), true)
  assert.equal(mentionsSite('check my paypal balance', 'paypal.com'), true, 'the main label is enough')
  assert.equal(asksFor('把这份总结发给 Ana', 'send'), true)
  assert.equal(asksFor('tidy my notes', 'delete'), false)
})

test('recommend: access is recommended only for what the user asked for, never after suspicious text', () => {
  assert.deepEqual(recommendAccess({ userText: 'open Chrome', apps: [chrome] }), { pick: 'allow', why: 'mentioned', vars: { apps: ['Google Chrome'] } })
  assert.equal(recommendAccess({ userText: 'open Chrome', apps: [chrome, notes] }).pick, 'deny', 'an app the user never mentioned')
  assert.equal(recommendAccess({ userText: 'open Chrome', apps: [chrome], tainted: true }).why, 'injection')
  const sensitive = (s) => (s === 'paypal.com' ? { kind: 'pay' } : undefined)
  assert.equal(recommendAccess({ userText: 'open Chrome', apps: [chrome], sites: ['paypal.com'], sensitive }).why, 'sensitiveSite')
  assert.equal(recommendAccess({ userText: 'pay on paypal in Chrome', apps: [chrome], sites: ['paypal.com'], sensitive }).pick, 'allow')
})

test('recommend: high-impact actions are recommended once when asked for or planned, otherwise denied', () => {
  assert.deepEqual(recommendImpact({ userText: 'delete the empty notes', kind: 'delete' }), { pick: 'once', why: 'asked' })
  assert.deepEqual(recommendImpact({ userText: 'tidy up', kind: 'delete', inPlan: true }), { pick: 'once', why: 'plan' })
  assert.deepEqual(recommendImpact({ userText: 'tidy up', kind: 'send' }), { pick: 'deny', why: 'notAsked' })
  assert.equal(recommendImpact({ userText: 'send it', kind: 'send', tainted: true }).pick, 'deny')
  assert.equal(recommendImpact({ userText: 'log in to my bank', kind: 'sensitive', label: 'bank.example' }).pick, 'deny')
  assert.equal(recommendImpact({ userText: 'copy the totals into Mail', kind: 'flow:Numbers' }).pick, 'once')
})
