import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { render, type Dashboard } from '../src/display.ts'
import { alertColors, alertSound } from '../src/feedback.ts'
import { createMeterTransition } from '../src/meter-transition.ts'
import { createChatFollower, createToolPlayback, observedStatus } from '../src/overview.ts'
import { planProgress, readPlan } from '../src/plan.ts'
import { defaultPreferences, displayPreferences, readPreferences } from '../src/preferences.ts'
import type { Chat } from '../src/sessions.ts'

const a: Chat = { id: 'a', client: 'Desktop', status: 'Working', project: 'One', activityAt: 0 }
const b: Chat = { id: 'b', client: 'CLI', status: 'Working', project: 'Two', activityAt: 0 }
const c: Chat = { ...a, id: 'c', status: 'Ended' }
const view: Dashboard = { page: 'Overview', chats: [a, b], selected: a, quotaOffset: 0, now: 0 }

test('auto follows running chats across clients, leaves time for completion and handles an archive', () => {
  const follow = createChatFollower()
  const none = new Map()
  assert.equal(follow.update([c, a, b], 'c', 0, 'Auto', none, true), a)
  assert.equal(follow.update([b, a], 'a', 100, 'Auto', none, true), a)
  assert.equal(follow.update([b, a], 'a', 8100, 'Auto', none, true), b)
  assert.equal(follow.update([a, b], 'b', 8200, 'Auto', none, true), b)
  const ended = { ...b, status: 'Ended' } as const
  assert.equal(follow.update([a, ended], 'b', 8500, 'Auto', none, true), ended)
  assert.equal(follow.update([a, ended], 'b', 10400, 'Auto', none, true), a)
  assert.equal(follow.update([c], 'a', 10500, 'Manual', none, true), c)
  assert.equal(follow.update([], 'c', 10600, 'Auto', none, true), undefined)
})

test('requests preempt rotation and manual grace, stay stable during review and hand off after resolution', () => {
  const follow = createChatFollower()
  const live = new Map<string, 'Approval' | 'Question'>([['b', 'Approval']])
  follow.pin(0)
  assert.equal(follow.update([a, b], 'a', 100, 'Auto', live, false), a)
  assert.equal(follow.update([a, b], 'a', 100, 'Manual', live, true), a)
  assert.equal(follow.update([a, b], 'a', 100, 'Auto', live, true), b)
  live.set('a', 'Question')
  assert.equal(follow.update([a, b], 'b', 12000, 'Auto', live, true), b)
  live.delete('b')
  assert.equal(follow.update([a, b], 'b', 12100, 'Waiting only', live, true), a)
  live.clear()
  const waiting = { ...b, status: 'Question' } as const
  assert.equal(follow.update([a, waiting], 'a', 12200, 'Auto', live, true), waiting)
  assert.equal(follow.update([a, c], 'c', 13000, 'Waiting only', live, true), c)
})

test('steering is transient and never hides a question, approval or turn completion', () => {
  const chat = { ...a, steeredAt: 200 }
  assert.equal(observedStatus(chat, 3050, new Map()), 'Steered')
  assert.equal(observedStatus(chat, 3200, new Map()), 'Working')
  assert.equal(observedStatus(chat, 300, new Map([['a', 'Approval']])), 'Approval')
  assert.equal(observedStatus({ ...chat, status: 'Question' }, 300, new Map()), 'Question')
  assert.equal(observedStatus({ ...chat, status: 'Ended' }, 300, new Map()), 'Ended')
  assert.equal(alertColors.Steered, '#37DFFFFF')
  assert(alertSound('Steered').length > 0)
})

test('calls shorter than a scan get readable time after the preceding scroll, without replay or cross-chat leakage', () => {
  const playback = createToolPlayback()
  const chat = { ...a, recentTools: [{ id: '1', name: 'Terminal', at: 20 }, { id: '2', name: 'Edit files', at: 50 }] }
  assert.equal(playback.update(chat, undefined, 100, true), 'Terminal')
  playback.settling(950)
  assert.equal(playback.update(chat, undefined, 2000, true), 'Terminal')
  assert.equal(playback.update(chat, undefined, 2200, true), 'Edit files')
  assert.equal(playback.update(chat, undefined, 3800, true), undefined)
  assert.equal(playback.update(chat, 'Code Mode', 4000, true, ['Read files', 'Search files']), 'Read files')
  assert.equal(playback.update(chat, undefined, 5550, true), 'Search files')
  assert.equal(playback.update(b, undefined, 5600, true), undefined)
  assert.equal(playback.update(a, 'Code Mode', 5700, true), 'Search files')
  assert.equal(playback.update({ ...a, turnId: 'new', step: 'View image' }, 'Code Mode', 5800, true), 'View image')
  assert.equal(playback.update({ ...a, status: 'Approval' }, undefined, 5900, true), undefined)
})

test('plan rows and agent progress are scoped to the parent and keep the current step readable', () => {
  const plan = readPlan([{ step: 'Inspect', status: 'completed' }, { step: 'Check\nresults', status: 'inProgress' }, { step: 'Report', status: 'pending' }])!
  assert.deepEqual(planProgress(plan), { index: 1, count: '1/3', current: 'Check results' })
  assert.equal(readPlan([{ step: 'Broken', status: 'unknown' }]), undefined)
  const selected: Chat = { ...a, plan, agents: [{ id: 'worker', name: 'Test worker', status: 'Tool', step: 'Read files', activityAt: 0, plan }] }
  const lines = (settings: Partial<Dashboard>) => Object.fromEntries(render({ ...view, selected, ...settings }).flatMap(item => item.type === 'text' ? [[item.id, item.text]] : []))
  assert.equal(lines({})['back.line.3'], 'Plan 1/3 / Check results')
  assert.equal(lines({ page: 'Agents' })['back.line.1'], 'Tool / Read files')
  assert.equal(lines({ page: 'Agents' })['back.line.2'], 'Plan 1/3 / Check results')
  assert.equal(lines({ page: 'Plan' })['front.detail'], 'Check results')
  const browse = lines({ page: 'Plan', focus: true, planIndex: 2 })
  assert.equal(browse['front.list.row.2'], '- Report')
  assert.equal(browse['front.detail'], undefined)
  assert.equal(lines({ page: 'Plan', selected: b })['front.detail'], 'No steps yet')
})

test('motion presets keep independent preferences and a saved rim migrates to edge lights', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'busy-prefs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'settings.json')
  const prefs = await readPreferences(file)
  assert.equal(prefs.motionMix, 'All layers')
  assert.equal(prefs.endedSweep, true)
  assert.equal(prefs.follow, 'Auto')
  await writeFile(file, JSON.stringify({ statusPill: 'Traveling rim', endedSweep: false }))
  const migrated = await readPreferences(file)
  assert.equal(migrated.statusPill, 'Edge lights')
  assert.equal(migrated.endedSweep, false)
  const minimal = displayPreferences({ ...prefs, motionMix: 'Logo only' })
  assert(minimal.animateLogo && !minimal.motion && !minimal.animateAge && !minimal.animateMeters && !minimal.scroll && !minimal.endedSweep)
  assert.equal(minimal.statusPill, 'Off')
  assert.equal(minimal.statusEffect, 'Instant')
  assert.equal(displayPreferences({ ...prefs, motionMix: 'Still' }).animateLogo, false)
  assert.equal(prefs.statusPill, 'By status')
  const meters = createMeterTransition()
  const quota = (remaining: number) => ({ at: 0, rows: [{ id: 'weekly', label: 'Weekly', remaining }] })
  meters.update({ ...view, quota: quota(5) }, 0)
  assert.equal(meters.update({ ...view, quota: quota(100) }, 100).nextAt, 140)
  assert.equal(meters.update({ ...view, quota: quota(100), preferences: { ...defaultPreferences, animateMeters: false } }, 120).nextAt, Infinity)
})

test('five completed tools play in order before Thinking, even across a request in another chat', () => {
  const playback = createToolPlayback()
  const labels = ['Terminal', 'Read files', 'Edit files', 'Browse web', 'View image']
  const chat = { ...a, recentTools: labels.map((name, i) => ({ id: String(i), name, at: i * 10 })) }
  const waiting = { ...b, status: 'Question' as const }
  assert.equal(playback.update(chat, undefined, 100, true), labels[0])
  assert.equal(playback.update(waiting, undefined, 1800, true), undefined)
  for (let i = 1; i < labels.length; i++) {
    const time = i * 2500 + 5000
    assert.equal(playback.update(chat, undefined, time, true), labels[i])
    playback.settling(time + 1200)
    assert.equal(playback.update(chat, undefined, time + 2300, true), labels[i])
  }
  assert.equal(playback.update(chat, undefined, 18000, true), undefined)
  assert(render({ ...view, selected: chat }).some(item => item.id === 'front.detail' && item.type === 'text' && item.text === 'Thinking'))
})

test('background calls are saved for the next rotation and turn completion discards the backlog', () => {
  const playback = createToolPlayback()
  playback.observe([a, b], a.id, 0)
  const chat = { ...b, recentTools: [{ id: 'one', name: 'Terminal / Edit files / View image', at: 100 }] }
  playback.observe([a, chat], a.id, 200)
  assert.equal(playback.update(chat, undefined, 8100, true), 'Terminal')
  assert.equal(playback.update(chat, undefined, 9700, true), 'Edit files')
  assert.equal(playback.update({ ...chat, status: 'Ended' }, undefined, 9800, true), undefined)
  assert.equal(playback.update({ ...b, turnId: 'new' }, undefined, 10100, true), undefined)
})
