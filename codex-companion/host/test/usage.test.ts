import assert from 'node:assert/strict'
import { test } from 'node:test'
import { render } from '../src/display.ts'
import { normalizeQuota } from '../src/usage.ts'

test('a weekly-only plan has one meter even when weekly is primary', () => {
  const rows = normalizeQuota({ rateLimits: { primary: { windowDurationMins: 10080, usedPercent: 24, resetsAt: 1800000000 }, secondary: null } })
  assert.deepEqual(rows.map(({ label, remaining, resetsAt }) => ({ label, remaining, resetsAt })), [{ label: 'Weekly', remaining: 76, resetsAt: 1800000000 }])
})

test('rollout windows use their reported periods and include additional buckets', () => {
  const rows = normalizeQuota({ rate_limits_by_limit_id: {
    codex: { primary: { window_minutes: 10080, used_percent: 8 }, secondary: { window_minutes: 300, used_percent: 0 } },
    alternate: { limit_name: 'Extra', primary: { window_minutes: 60, used_percent: 100 } },
  } })
  assert.deepEqual(rows.map(({ label, remaining }) => [label, remaining]), [['5 hour', 100], ['Weekly', 92], ['Extra 1h', 0]])
})

test('missing durations and limits never imply a five-hour window', () => {
  assert.deepEqual(normalizeQuota({ rateLimits: { primary: null, secondary: null } }), [])
  const rows = normalizeQuota({ primary: { used_percent: 15 }, secondary: { used_percent: null } })
  assert.deepEqual(rows.map(({ label }) => label), ['Usage'])
})

test('a weekly-only quota page has one row with distinct IDs for the number and meter', () => {
  const now = Date.now()
  const rows = normalizeQuota({ primary: { window_minutes: 10080, used_percent: 24 } })
  const elements = render({ page: 'Usage', chats: [], quota: { rows, at: now }, quotaOffset: 0, now })
  const ids = elements.map(element => element.id)
  const backLabels = elements.flatMap(element => element.type === 'text' && element.display === 'back' ? [element.text] : [])
  assert.equal(new Set(ids).size, ids.length)
  assert(backLabels.includes('Weekly'))
  assert(backLabels.includes('76%'))
  assert(!backLabels.includes('5 hour'))
})
