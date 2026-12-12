import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { BusyBar } from '../src/busy.ts'
import { pages, render } from '../src/display.ts'
import { smallWidth } from '../src/front-subtitle.ts'
import { createFrontTransition } from '../src/front-transition.ts'
import { createListViewport } from '../src/list-viewport.ts'
import { createMeterTransition, meterResetAnimation } from '../src/meter-transition.ts'
import { defaultPreferences, nextOverviewDetail, pageMenu, preferenceChoices } from '../src/preferences.ts'
import type { Chat } from '../src/sessions.ts'
import { createStatusCue, statusPillAnimation } from '../src/status-pill.ts'

const now = Date.now()
const logo = { path: 'codex-logo.anim', width: 16, height: 16, still: true }
const current = { id: 'chat', status: 'Working', project: 'Fixture', activityAt: now } satisfies Chat

test('every page uses the full logo height and loops only while the chat is active', () => {
  for (const page of pages) {
    for (const [status, loops] of [['Working', true], ['Tool', true], ['Idle', false], ['Approval', false], ['Ended', false]] as const) {
      const selected = { ...current, status }
      const element = render({ page, chats: [selected], selected, quotaOffset: 0, logo, now }).find(item => item.type === 'animation')
      assert(element)
      assert.equal(element.x, 0)
      assert.equal(element.y, 0)
      assert.equal(element.id, loops ? 'front.logo' : 'front.logo.idle')
      assert.equal(element.loop, loops)
      assert.equal(element.section, loops ? undefined : 'idle')
    }
  }
})

test('Ended has a static Codex bitmap if the animation cannot supply a still frame', () => {
  const ended = { ...current, status: 'Ended' as const }
  for (const page of pages) {
    for (const available of [undefined, { ...logo, still: false }]) {
      const elements = render({ page, chats: [ended], selected: ended, quotaOffset: 0, logo: available, now })
      assert(elements.some(element => element.id === 'front.logo.still' && element.type === 'xpmbitmap'))
      assert(!elements.some(element => element.id === 'front.mark'))
    }
  }
})

test('the front shows details for each page and marks active selections', () => {
  const selected = { ...current, model: 'gpt-5.5', effort: 'high', context: { used: 172032, capacity: 262144, at: now } }
  const quota = { at: now, rows: [{ id: 'five', label: '5 hour', remaining: 78 }, { id: 'weekly', label: 'Weekly', remaining: 43, resetsAt: Math.floor(now / 1000) }] }
  const expected = [
    ['Overview', 'Working', undefined, 'Thinking'],
    ['Usage', 'Weekly', '43%', /^> [A-Z][a-z]{2} \d{2}:\d{2}$/],
    ['Context', 'Context', '66%', '172K / 262K'],
    ['Chats', 'Chats', '1/1', 'Fixture'],
    ['Settings', 'Settings', 'high', 'gpt-5.5'],
  ] as const
  for (const [page, title, value, detail] of expected) {
    const elements = render({ page, selected, chats: [selected], quota, quotaOffset: 1, focus: true, now, preferences: { ...defaultPreferences, menuStyle: 'Classic' } })
    const front = new Map(elements.flatMap(element => element.display === 'front' && element.type === 'text' ? [[element.id, element.text] as const] : []))
    assert.equal(front.get('front.title'), title)
    assert.equal(front.get('front.value'), value)
    if (typeof detail === 'string') assert.equal(front.get('front.detail'), detail)
    else assert.match(front.get('front.detail') ?? '', detail)
    if (page === 'Overview') {
      assert(elements.some(element => element.id === 'front.detail' && element.type === 'text' && element.font === 'small' && element.width === 44))
      assert(elements.some(element => element.id === 'back.line.2' && element.type === 'text' && element.text === 'gpt-5.5 / high'))
    }
  }
})

test('front meters fill vertically and warn when context or quota headroom is low', () => {
  for (const [used, remaining, color] of [[20, 75, '#69DC9FFF'], [70, 30, '#FFC261FF'], [90, 10, '#FF6262FF']] as const) {
    const quota = { at: now, rows: [{ id: 'weekly', label: 'Weekly', remaining }] }
    const selected = { ...current, context: { used, capacity: 100, at: now } }
    const view = { chats: [selected], selected, quota, quotaOffset: 0, now }
    const overview = render({ ...view, page: 'Overview' })
    const context = render({ ...view, page: 'Context' })
    const usage = render({ ...view, page: 'Usage' })
    for (const [elements, id, value] of [[overview, 'front.first.value', remaining], [overview, 'front.second.value', used], [usage, 'front.meter.value', remaining], [context, 'front.meter.value', used]] as const) {
      const meter = elements.find(element => element.id === id)
      assert(meter?.type === 'rectangle' && meter.display === 'front')
      assert.equal(meter.width, 3)
      const pixels = Math.round(42 * value / 100)
      assert.equal(meter.height, Math.floor(pixels / 3))
      assert.equal(meter.y + meter.height, 15)
      assert.deepEqual(meter.fill_colors, [color])
      const partial = elements.find(element => element.id === id.replace('.value', '.partial'))
      if (pixels % 3) {
        assert(partial?.type === 'rectangle')
        assert.equal(partial.width, pixels % 3)
        assert.equal(partial.height, 1)
        assert.equal(partial.x, meter.x)
        assert.equal(partial.y, meter.y - 1)
        assert.deepEqual(partial.fill_colors, [color])
      } else assert.equal(partial, undefined)
    }
    const rear = context.find(element => element.id === 'back.context.value')
    assert(rear?.type === 'rectangle')
    assert.equal(rear.width, Math.round(142 * used / 100))
  }
})

test('Context uses the same reading on both screens and a fixed five-pixel front value', () => {
  const selected = { ...current, context: { used: 473256, capacity: 500000, at: now } }
  const elements = render({ page: 'Context', chats: [selected], selected, quotaOffset: 0, now })
  const value = elements.find(element => element.id === 'front.value')
  assert(value?.type === 'text')
  assert.equal(value.text, '95%')
  assert.equal(value.font, 'small')
  assert.equal(value.scroll_rate, undefined)
  assert(elements.some(element => element.id === 'back.line.1' && element.type === 'text' && element.text.startsWith('95% used')))
})

test('long details use native scrolling and a Start menu fits both displays', () => {
  const selected = { ...current, project: 'fixture-with-a-project-name-longer-than-the-front-display' }
  const view = { page: 'Chats', chats: [selected], selected, quotaOffset: 0, now } as const
  const detail = render(view).find(item => item.id === 'front.detail')
  assert(detail?.type === 'text' && detail.scroll_rate === 1080)
  assert.equal(detail.text, selected.project)
  const menu = render({ ...view, menuIndex: 1 })
  assert(menu.some(item => item.type === 'text' && item.display === 'front' && item.text === 'Order'))
  assert(menu.some(item => item.type === 'text' && item.id === 'back.title' && item.text === 'Codex > Chats'))
  const rowFocus = menu.find(item => item.id === 'back.focus')
  assert(rowFocus?.type === 'rectangle')
  const editing = render({ ...view, menuIndex: 1, menuEdit: { value: 'Name', previous: true, next: false } })
  const valueFocus = editing.find(item => item.id === 'back.edit')
  assert(valueFocus?.type === 'rectangle')
  assert.equal(valueFocus.y, rowFocus.y)
  assert(valueFocus.width < rowFocus.width)
  assert(!editing.some(item => item.id === 'back.focus'))
  assert(editing.some(item => item.id === 'back.edit.next' && item.type === 'text' && item.color === '#777777FF'))
  assert(editing.some(item => item.id === 'back.list.value.1' && item.type === 'text' && item.text === 'Name'))
  const before = menu.find(item => item.id === 'back.list.row.0')
  const after = editing.find(item => item.id === 'back.list.row.0')
  assert(before?.type === 'text' && after?.type === 'text')
  assert.equal(after.text, 'Choose chat')
  assert.equal(after.y, before.y)
  assert(Number.parseInt(after.color.slice(1, 3), 16) < Number.parseInt(before.color.slice(1, 3), 16))
  assert(!menu.some(item => item.id === 'front.value' && item.type === 'text' && item.text === '1/1'))
})

test('classic pickers keep their visible rows anchored and move the scrollbar with the viewport', () => {
  const chats = Array.from({ length: 10 }, (_, index) => ({ ...current, id: `chat-${index}`, title: `Chat ${index}` }))
  const rows = chats.map(chat => ({ id: chat.id, label: chat.title, chat }))
  const viewport = createListViewport()
  const paint = (index: number, time: number) => viewport.update(time, resolve =>
    render({ page: 'Chats', focus: true, selected: chats[0], chatPicker: { key: 'picker:Chats:chats:fixture', title: 'Fixture', rows, index }, chats, quotaOffset: 0, now, preferences: { ...defaultPreferences, menuStyle: 'Classic' } }, undefined, resolve)
  )
  const find = (frame: ReturnType<typeof paint>, id: string) => frame.result.find(element => element.id === id)
  const entry = paint(0, 0)
  const dashboard = render({ page: 'Chats', selected: chats[0], chats, quotaOffset: 0, now })
  assert.equal(dashboard.filter(element => element.id.startsWith('back.pane.')).length, pages.length)
  assert(!entry.result.some(element => element.id.startsWith('back.pane.')))
  const atEdge = paint(3, 100)
  assert.equal(find(entry, 'back.list.row.0')?.y, find(atEdge, 'back.list.row.0')?.y)
  assert.equal(find(entry, 'back.scroll.thumb')?.y, find(atEdge, 'back.scroll.thumb')?.y)
  const scrolling = paint(4, 200)
  assert(find(scrolling, 'back.list.clip.bottom'))
  assert(find(scrolling, 'back.focus'))
  assert(scrolling.nextAt < Infinity)
  const moved = paint(4, 400)
  assert.equal(find(moved, 'back.list.row.0'), undefined)
  assert.equal(find(moved, 'back.list.row.1')?.y, 22)
  assert(find(moved, 'back.scroll.thumb')!.y > find(entry, 'back.scroll.thumb')!.y)
  const backUp = paint(3, 500)
  assert.equal(find(backUp, 'back.list.row.1')?.y, 22)
  const idle = paint(3, 1500)
  assert.equal(idle.nextAt, Infinity)
  assert.notDeepEqual(find(backUp, 'back.scroll.thumb'), find(idle, 'back.scroll.thumb'))
  assert(find(idle, 'front.scroll.thumb'))
})

test('native lists snap, exchange name and value emphasis, and fade both scrollbars completely', () => {
  const viewport = createListViewport()
  const index = pageMenu('Settings', defaultPreferences).findIndex(item => item.action === 'statusPill')
  const paint = (index: number, time: number, edit = false) => viewport.update(time, resolve =>
    render({ page: 'Settings', selected: current, chats: [current], quotaOffset: 0, menuIndex: index, now,
      menuEdit: edit ? { value: 'Edge lights', previous: true, next: true } : undefined }, undefined, resolve)
  )
  const row = (frame: ReturnType<typeof paint>, id: string) => frame.result.find(element => element.id === id)
  const label = (frame: ReturnType<typeof paint>, id: string) => {
    const item = row(frame, id)
    assert(item?.type === 'text')
    return item
  }
  paint(0, 0)
  const browse = paint(index, 100)
  assert.equal(browse.nextAt, 2100)
  assert(!row(browse, 'back.list.clip.top'))
  const focus = row(browse, 'back.focus')
  assert(focus?.type === 'rectangle' && focus.radius)
  const edit = paint(index, 200, true)
  const name = `front.list.row.${index}`
  const value = `front.list.value.${index}`
  assert.equal(label(browse, name).y, 4)
  assert.equal(label(browse, name).color, '#FFFFFFFF')
  assert.equal(label(browse, value).color, '#666666FF')
  assert.equal(label(edit, name).color, '#666666FF')
  assert.equal(label(edit, value).color, '#FFFFFFFF')
  assert.equal(label(edit, value).scroll_start_delay, 1000)
  assert.equal(label(edit, `front.list.row.${index - 1}`).scroll_rate, undefined)
  assert.equal(label(edit, `back.list.row.${index - 1}`).scroll_rate, undefined)
  assert(row(edit, 'front.edit.next'))
  const fading = paint(index, 2300)
  const idle = paint(index, 2450)
  for (const screen of ['front', 'back']) {
    assert.notDeepEqual(row(browse, screen + '.scroll.thumb'), row(fading, screen + '.scroll.thumb'))
    assert(!row(idle, screen + '.scroll.track'))
    assert(!row(idle, screen + '.scroll.thumb'))
  }
  assert.equal(idle.nextAt, Infinity)
  assert(row(paint(index + 1, 2600), 'front.scroll.thumb'))
})

test('cycling front details keeps the same rear dashboard and gives requests priority', () => {
  const selected = { ...current, title: 'Design review', status: 'Tool' as const, model: 'gpt-6.2-sol', step: 'Read files', context: { used: 100, capacity: 200, at: now } }
  const base = { page: 'Overview', selected, chats: [selected], now, quotaOffset: 0 } as const
  const rear = render(base).filter(element => element.display === 'back')
  let detail = defaultPreferences.overview
  for (const expected of ['Read files', '6.2-sol', 'Ctx 50%', 'Context 50%', 'Agents 0/0', 'Design review']) {
    const frame = render({ ...base, overviewDetail: detail })
    assert.deepEqual(frame.filter(element => element.display === 'back'), rear)
    assert(frame.some(element => element.type === 'text' && element.id === 'front.detail' && element.text === expected))
    const pending = render({ ...base, overviewDetail: detail, liveAttention: 'Question', liveRequests: 1 })
    assert(pending.some(element => element.id === 'front.prompt' && element.type === 'text' && element.text === 'Start: view'))
    detail = nextOverviewDetail(detail)
  }
  assert.equal(detail, defaultPreferences.overview)
})

test('motion follows the reported tier and clears on completion or when disabled', () => {
  const view = { page: 'Overview', chats: [current], quotaOffset: 0, motion: 'particles.anim', now } as const
  for (const [status, tier, expected] of [
    ['Working', 'default', 'normal'], ['Working', 'priority', 'fast'], ['Tool', 'ultra-fast', 'ultrafast'],
    ['Question', 'priority', 'question'], ['Approval', 'ultrafast', 'approval'], ['Ended', 'ultrafast', undefined],
  ] as const) {
    const selected = { ...current, status, tier }
    const particle = render({ ...view, selected }).find(item => item.id === 'front.motion')
    assert.equal(particle?.type === 'animation' ? particle.section : undefined, expected)
  }
  assert(!render({ ...view, selected: current, preferences: { ...defaultPreferences, motion: false } }).some(item => item.id === 'front.motion'))
})

test('Overview defaults to Scramble and supports four animations and instant changes', () => {
  const animation = createFrontTransition()
  const frame = (selected: Chat) => render({ page: 'Overview', chats: [selected], selected, quotaOffset: 0, now })
  const at = (elements: ReturnType<typeof render>, id: string) => {
    const element = elements.find(item => item.id === id)
    assert(element?.type === 'text')
    return element
  }
  const working = { ...current, model: 'gpt-6.2-sol', effort: 'xhigh' }
  const sameDetail = { ...working, status: 'Tool' as const }
  assert.equal(animation.update(frame(working), current.id, 0).nextAt, Infinity)
  const begin = animation.update(frame(sameDetail), current.id, 100)
  assert.notEqual(at(begin.elements, 'front.title').text, 'Tool')
  assert.deepEqual(at(begin.elements, 'front.detail'), at(frame(sameDetail), 'front.detail'))
  const midpoint = animation.update(frame(sameDetail), current.id, 600)
  assert.match(at(midpoint.elements, 'front.title').text, /^To/)
  const resting = animation.update(frame(sameDetail), current.id, 1100)
  assert.deepEqual(resting.elements, frame(sameDetail))
  assert.equal(resting.nextAt, Infinity)

  const choices = preferenceChoices(defaultPreferences, 'statusEffect')
  assert.deepEqual(choices.map(choice => choice.label), ['Scramble', 'Color sweep', 'Soft settle', 'Pixel reveal', 'Instant'])
  assert(choices[0].selected)
  animation.update(frame(working), current.id, 0, 'Instant')
  assert.deepEqual(animation.update(frame(sameDetail), current.id, 100, 'Instant').elements, frame(sameDetail))
  for (const effect of ['Color sweep', 'Soft settle', 'Pixel reveal'] as const) {
    animation.reset()
    animation.update(frame(working), current.id, 0, effect)
    const active = animation.update(frame(sameDetail), current.id, 100, effect)
    const title = at(active.elements, 'front.title')
    if (effect === 'Color sweep') assert(active.elements.some(element => element.id === 'front.effect.head') && title.text === 'Tool')
    if (effect === 'Soft settle') assert(title.y < 0 && title.text === 'Working')
    if (effect === 'Pixel reveal') assert(title.width < at(frame(sameDetail), 'front.title').width && title.text === 'Tool')
    assert.deepEqual(animation.update(frame(sameDetail), current.id, 1100, effect).elements, frame(sameDetail))
  }
})

test('subtitle changes carry the active scroll position into an eased handoff', () => {
  const animation = createFrontTransition()
  const tool = { ...current, status: 'Tool' as const, model: 'gpt-6.2-sol', effort: 'high', step: 'Reading the display firmware and comparing the animated frames' }
  const working = { ...tool, status: 'Working' as const, step: undefined }
  const frame = (selected: Chat, scroll = true) => render({ page: 'Overview', chats: [selected], selected, quotaOffset: 0, now, preferences: { ...defaultPreferences, scroll } })
  const details = (elements: ReturnType<typeof render>) => elements.flatMap(element => element.type === 'text' && element.id.startsWith('front.detail') ? [element] : [])
  animation.update(frame(tool), current.id, 0)
  const steady = animation.update(frame(tool), current.id, 2400)
  const [outgoing] = details(steady.elements)
  assert(outgoing.x < 17 && outgoing.text === tool.step)
  const handoff = animation.update(frame(working), current.id, 2400)
  assert.deepEqual(details(handoff.elements), [outgoing])
  let paired = false
  for (let at = 2500; at < 5000; at += 100) {
    const moving = details(animation.update(frame(working), current.id, at).elements)
    const old = moving.find(element => element.text === tool.step)
    const incoming = moving.find(element => element.text === 'Thinking')
    if (!old || !incoming) continue
    assert(old.x < outgoing.x && incoming.x > 17)
    assert.equal(old.width, smallWidth(tool.step))
    assert.equal(incoming.x - (old.x + old.width), 7)
    paired = true
  }
  assert(paired, 'the activity should follow the entire tool label and a seven-pixel gap')
  assert.equal(details(animation.update(frame(working), current.id, 5000).elements)[0].x, 17)
  animation.update(frame(tool, false), current.id, 5100)
  const stationary = animation.update(frame(working, false), current.id, 5200)
  assert.deepEqual(details(stationary.elements), details(frame(working, false)))
})

test('Question and Approval animate their titles while the action is readable immediately', () => {
  const quota = { at: now, rows: [{ id: 'five', label: '5 hour', remaining: 78 }, { id: 'weekly', label: 'Weekly', remaining: 43 }] }
  const frame = (selected: Chat, liveRequests = 0) => render({ page: 'Overview', chats: [selected], selected, quota, quotaOffset: 0, liveRequests, now })
  const engine = createFrontTransition()
  for (const [status, hint] of [['Question', 'Start: view'], ['Approval', 'Open Codex']] as const) {
    engine.reset()
    engine.update(frame({ ...current, status: 'Tool', step: 'Reading reports and analyzing results' }), current.id, 0)
    const incoming = frame({ ...current, status }, status === 'Question' ? 1 : 0)
    const active = engine.update(incoming, current.id, 2000)
    const title = active.elements.find(element => element.id === 'front.title')
    const prompt = active.elements.find(element => element.id === 'front.prompt')
    assert(title?.type === 'text' && title.text !== status)
    assert(prompt?.type === 'text' && prompt.text === hint && !prompt.scroll_rate && smallWidth(hint) <= prompt.width)
    assert(!active.elements.some(element => element.id.startsWith('front.detail')))
    assert.deepEqual(engine.update(incoming, current.id, 3100).elements, incoming)
  }
})

test('Ended rolls changing digits within half a second and shows old chat dates in place', () => {
  const animation = createFrontTransition()
  const reference = new Date(2026, 11, 8, 12).getTime()
  const chat = { ...current, status: 'Ended' as const, activityAt: reference }
  const frame = (timestamp: number, selected = chat) => render({ page: 'Overview', chats: [selected], selected, quotaOffset: 0, now: timestamp })
  const label = (elements: ReturnType<typeof render>) => elements.find(element => element.id === 'front.age')
  const refresh = (at: number) => animation.update(frame(at), chat.id, at)
  const digits = (elements: ReturnType<typeof render>) => elements.find(element => element.id === 'front.age.digits')
  const first = refresh(reference + 9 * 60_000)
  assert(label(first.elements)?.type === 'text')
  const start = reference + 10 * 60_000
  const roll = refresh(start)
  const middle = refresh(start + 300)
  assert.deepEqual(digits(roll.elements), digits(first.elements))
  assert.notDeepEqual(digits(roll.elements), digits(middle.elements))
  assert.equal(roll.nextAt, start + 100)
  const steady = refresh(start + 500)
  assert.notDeepEqual(digits(steady.elements), digits(middle.elements))
  assert.deepEqual(label(steady.elements), label(first.elements))
  assert.equal(steady.nextAt, Infinity)
  const old = { ...chat, id: 'old', activityAt: new Date(2025, 10, 9, 12).getTime() }
  const initial = animation.update(frame(reference, old), old.id, reference)
  const date = label(initial.elements)
  assert(date?.type === 'text' && date.text === '9 Nov 25' && date.scroll_rate === undefined)
  assert(!initial.elements.some(element => element.id === 'front.age.digits'))
})

test('status pills are separate from the text effect and the one-shot green sweep', () => {
  const choices = preferenceChoices({ ...defaultPreferences, statusEffect: 'Color sweep' }, 'statusPill')
  assert.deepEqual(choices.map(choice => choice.label), ['Off', 'By status', 'Waves', 'Edge lights', 'Code lines', 'Flowing sheen', 'Soft glow'])
  assert(choices[1].selected)
  assert(choices.every(choice => choice.preferences.statusEffect === 'Color sweep'))
  const find = (elements: ReturnType<typeof render>) => elements.find(element => element.id.startsWith('front.pill'))
  const view = { page: 'Overview', chats: [current], selected: current, quotaOffset: 0, now, pill: 'status.anim' } as const
  assert.equal(find(render({ ...view, preferences: choices[0].preferences })), undefined)
  for (const { preferences } of choices.slice(1)) {
    const working = find(render({ ...view, preferences }))
    assert(working?.type === 'animation' && working.section === 'working' && working.loop)
    const done = { ...view, selected: { ...current, status: 'Ended' as const }, preferences }
    const steady = find(render(done))
    assert(steady?.type === 'animation' && steady.section === 'ended' && !steady.loop)
    const finish = find(render({ ...done, statusCue: 'sweep', preferences: { ...preferences, endedSweep: true } }))
    assert(finish?.type === 'animation' && finish.section === 'sweep' && !finish.loop)
    const encoded = statusPillAnimation(preferences.statusPill)
    assert.equal(encoded[11], 2)
    assert.equal(encoded[16], 60)
    assert(encoded.includes(Buffer.from('working\0')) && encoded.includes(Buffer.from('sweep\0')))
  }
  const finishAlone = render({ ...view, selected: { ...current, status: 'Ended' }, statusCue: 'sweep', preferences: { ...defaultPreferences, statusPill: 'Off', endedSweep: true } })
  const accent = find(finishAlone)
  assert(accent?.type === 'animation' && accent.section === 'sweep' && !accent.loop)
  assert.equal(finishAlone.find(element => element.id === 'front.title')?.x, 17)
})

test('Balanced lets the pill take over while All layers keeps the particles and active logo', () => {
  const base = { page: 'Overview', chats: [current], selected: current, quotaOffset: 0, now, pill: 'status.anim', motion: 'motion.anim', logo } as const
  const animations = (elements: ReturnType<typeof render>) => elements.filter(item => item.type === 'animation').map(item => item.id)
  assert.deepEqual(animations(render({ ...base, preferences: { ...defaultPreferences, motionMix: 'Balanced' } })), ['front.logo.idle', 'front.pill.working'])
  assert.deepEqual(animations(render({ ...base, preferences: { ...defaultPreferences, motionMix: 'All layers' } })), ['front.motion', 'front.logo', 'front.pill.working'])
  assert.deepEqual(animations(render({ ...base, preferences: { ...defaultPreferences, statusPill: 'Off' } })), ['front.motion', 'front.logo'])
  assert.deepEqual(animations(render({ ...base, pill: undefined })), ['front.motion', 'front.logo'])
})

test('one-shot cues play once for the visible chat and never on its first appearance', () => {
  const prefs = { ...defaultPreferences, endedSweep: true }
  for (const [status, section] of [['Ended', 'sweep'], ['Stopped', 'brake'], ['Error', 'warning']] as const) {
    const tracker = createStatusCue()
    assert.equal(tracker.update('first', status, 0, true, prefs), undefined)
    assert.equal(tracker.update('first', 'Working', 100, true, prefs), undefined)
    const finish = tracker.update('first', status, 200, true, prefs)
    assert(finish && finish.section === section && finish.until > 200)
    assert.equal(tracker.update('first', status, 500, true, prefs), finish)
    assert.equal(tracker.update('first', status, finish.until, true, prefs), undefined)
    assert.equal(tracker.update('other', status, 1400, true, prefs), undefined)
    tracker.update('other', 'Working', 1500, true, prefs)
    assert.equal(tracker.update('other', status, 1700, false, prefs), undefined)
    assert.equal(tracker.update('other', status, 1800, true, prefs), undefined)
    const disabled = { ...defaultPreferences, statusPill: 'Off' as const, endedSweep: false }
    tracker.update('other', 'Working', 1900, true, disabled)
    assert.equal(tracker.update('other', status, 2000, true, disabled), undefined)
  }
})

test('front meters retract on compaction and animate quota resets without delaying numeric readings', () => {
  const animation = createMeterTransition()
  const selected = { ...current, context: { used: 95, capacity: 100, at: now } }
  const view = { page: 'Context' as const, chats: [selected], selected, quotaOffset: 0, now }
  const fill = (elements: ReturnType<typeof render>) => {
    const element = elements.find(item => item.id === 'front.meter.value')
    return element?.type === 'rectangle' ? element : undefined
  }
  assert.equal(fill(animation.update(view, 0).elements)?.height, 13)
  const compacted = { ...view, selected: { ...selected, context: undefined } }
  const start = animation.update(compacted, 100)
  assert(start.elements.some(element => element.id === 'front.detail' && element.type === 'text' && element.text === 'No sample yet'))
  const falling = fill(animation.update(compacted, 2100).elements)
  assert(falling && falling.height < 13 && falling.height > 0)
  assert.notDeepEqual(falling.fill_colors, ['#FF6262FF'])
  assert.equal(fill(animation.update(compacted, 4100).elements), undefined)

  const usage = { ...view, page: 'Usage' as const, quota: { at: now, rows: [{ id: 'five', label: '5 hour', remaining: 10 }] } }
  const renewed = { ...usage, quota: { at: now, rows: [{ ...usage.quota.rows[0], remaining: 100 }] } }
  assert.equal(fill(animation.update(usage, 0).elements)?.height, 1)
  const reset = animation.update(renewed, 100)
  assert(reset.elements.some(element => element.id === 'front.value' && element.type === 'text' && element.text === '100%'))
  const rising = fill(animation.update(renewed, 2100).elements)
  assert(rising && rising.height > 1 && rising.height < 14)
  assert.notDeepEqual(rising.fill_colors, ['#69DC9FFF'])
  const updated = { ...usage, quota: { at: now + 2000, rows: [{ ...usage.quota.rows[0], remaining: 99 }] } }
  animation.update(updated, 2150)
  const settled = animation.update(updated, 4100)
  assert.equal(settled.nextAt, Infinity)
  assert.deepEqual(fill(settled.elements)?.fill_colors, ['#69DC9FFF'])
})

test('one draw runs both meter resets on the Bar, and the final readings replace the players', () => {
  const asset = meterResetAnimation()
  assert.equal(asset[16], 60)
  assert.equal(asset.readUInt32LE(26), 85)
  const tracker = createMeterTransition()
  const frame = (remaining: number, used?: number) => ({
    page: 'Overview' as const, quotaOffset: 0, chats: [current], meterAnimation: 'meters.anim', now,
    selected: { ...current, context: used === undefined ? undefined : { used, capacity: 100, at: now } },
    quota: { at: now, rows: [{ id: 'five', label: '5 hour', remaining }] },
  })
  tracker.update(frame(10, 95), 0)
  const reset = tracker.update(frame(100), 200)
  const players = (elements: ReturnType<typeof render>) => elements.filter(item => item.type === 'animation')
  assert.deepEqual(players(reset.elements).map(item => item.section), ['quota4', 'context40'])
  for (const player of players(reset.elements)) {
    assert(!player.loop && player.path === 'meters.anim')
    assert(asset.includes(Buffer.from(player.section + '\0')))
  }
  assert(reset.nextAt >= 4200)
  const halfway = tracker.update(frame(99), 2200)
  assert.deepEqual(players(halfway.elements), players(reset.elements))
  assert.equal(halfway.nextAt, reset.nextAt)
  const final = tracker.update(frame(99), reset.nextAt)
  assert.equal(final.nextAt, Infinity)
  assert.equal(players(final.elements).length, 0)
  assert(final.elements.some(item => item.id === 'front.first.value' && item.type === 'rectangle' && item.height === 14))
  assert(!final.elements.some(item => item.id.startsWith('front.second.')))
})

test('refreshing short-lived widgets preserves scrolling labels and page changes retire obsolete widgets', async t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const requests: { method?: string, elements: { id: string, display_until?: string }[] }[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    request.setEncoding('utf8')
    for await (const chunk of request) body += chunk
    requests.push({ method: request.method, elements: JSON.parse(body).elements })
    response.writeHead(200, { 'Content-Length': '16         ', 'Connection': 'close' })
    response.end('{"result":"OK"}\n')
  })
  t.after(() => server.close())
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object')
  const bar = new BusyBar(new URL(`http://127.0.0.1:${address.port}`))
  const quota = { at: now, rows: [{ id: 'weekly', label: 'Weekly', remaining: 75 }] }
  const view = { chats: [current], selected: current, quota, quotaOffset: 0, logo, now }
  await bar.draw(render({ ...view, page: 'Overview' }))
  t.mock.timers.tick(8100)
  assert.equal(bar.nextDrawAt, now + 8000)
  await bar.draw(render({ ...view, page: 'Overview' }))
  assert(requests[1].elements.some(element => element.id === 'front.bg'))
  assert(!requests[1].elements.some(element => element.id === 'front.title' || element.id === 'front.detail' || element.id === 'front.logo'))
  await bar.draw(render({ ...view, page: 'Usage' }))
  assert.deepEqual(requests.map(request => request.method), ['POST', 'POST', 'POST'])
  assert(requests[2].elements.some(element => element.id === 'front.first.value' && element.display_until === '1'))
  assert(requests[2].elements.some(element => element.id === 'back.title' && !element.display_until))
  assert(!requests[2].elements.some(element => element.id === 'front.bg' || element.id === 'front.logo'))
})

test('Activity shows a short heading between tools and leaves model information on its own detail', () => {
  const selected = { ...current, heading: 'Checking colors', model: 'gpt-6.2-sol' }
  const base = { page: 'Overview', selected, chats: [selected], now, quotaOffset: 0 } as const
  const label = (view: Parameters<typeof render>[0]) => render(view).find(item => item.id === 'front.detail' && item.type === 'text')
  assert.equal((label(base) as { text: string }).text, 'Checking colors')
  assert.equal((label({ ...base, liveTool: 'Terminal' }) as { text: string }).text, 'Terminal')
  assert.equal((label({ ...base, overviewDetail: 'Model' }) as { text: string }).text, '6.2-sol')
})

test('Code lines vary the start without re-uploading and retain a full minute of frames at every offset', () => {
  const asset = statusPillAnimation('By status')
  assert.deepEqual(asset, statusPillAnimation('By status'))
  const starts: number[] = []
  for (let offset = 34; offset < 34 + asset.readUInt32LE(18);) {
    const end = asset.indexOf(0, offset + 12)
    if (/^tool\d*$/.test(asset.toString('ascii', offset + 12, end))) {
      const first = asset.readUInt32LE(offset)
      assert(asset.readUInt32LE(offset + 4) + 1 - first >= 60 * 60)
      const position = asset.readUInt32LE(offset + 8)
      assert.equal(asset[position], 0x11)
      starts.push(position)
    }
    offset = end + 1
  }
  assert.equal(new Set(starts).size, 16)
  const tracker = createStatusCue()
  tracker.update('first', 'Tool', 0, true, defaultPreferences)
  const start = tracker.codeStart
  tracker.update('first', 'Tool', 400, true, defaultPreferences)
  assert.equal(tracker.codeStart, start)
  tracker.update('second', 'Tool', 410, true, defaultPreferences)
  assert.notEqual(tracker.codeStart, start)
})
