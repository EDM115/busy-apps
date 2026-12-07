import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { BusyBar } from '../src/busy.ts'
import { pages, render } from '../src/display.ts'
import { createFrontTransition } from '../src/front-transition.ts'
import { createMeterTransition } from '../src/meter-transition.ts'
import { defaultPreferences } from '../src/preferences.ts'
import type { Chat } from '../src/sessions.ts'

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
    ['Overview', 'Working', undefined, '5.5·high'],
    ['Usage', 'Weekly', '43%', /^> [A-Z][a-z]{2} \d{2}:\d{2}$/],
    ['Context', 'Context', '66%', '172K / 262K'],
    ['Chats', 'Chats', '1/1', '> Fixture'],
    ['Settings', 'Settings', 'high', 'gpt-5.5'],
  ] as const
  for (const [page, title, value, detail] of expected) {
    const elements = render({ page, selected, chats: [selected], quota, quotaOffset: 1, focus: true, now })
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
      assert.equal(meter.height, Math.round(14 * value / 100))
      assert.equal(meter.y + meter.height, 15)
      assert.deepEqual(meter.fill_colors, [color])
    }
    const rear = context.find(element => element.id === 'back.context.value')
    assert(rear?.type === 'rectangle')
    assert.equal(rear.width, Math.round(142 * used / 100))
  }
})

test('long details use native scrolling and a Start menu fits both displays', () => {
  const selected = { ...current, project: 'fixture-with-a-project-name-longer-than-the-front-display' }
  const view = { page: 'Chats', chats: [selected], selected, quotaOffset: 0, now } as const
  const detail = render(view).find(item => item.id === 'front.detail')
  assert(detail?.type === 'text' && detail.scroll_rate === 1080)
  assert.equal(detail.text, selected.project)
  const menu = render({ ...view, menuIndex: 1 })
  assert(menu.some(item => item.type === 'text' && item.display === 'front' && item.text === 'Chat order'))
  assert(menu.some(item => item.type === 'text' && item.id === 'back.title' && item.text === 'Chats menu'))
  assert(!menu.some(item => item.id === 'front.value' && item.type === 'text' && item.text === '1/1'))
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

test('Overview shuffles the changed title for one second and briefly fades changed details', () => {
  const animation = createFrontTransition()
  const frame = (selected: Chat) => render({ page: 'Overview', chats: [selected], selected, quotaOffset: 0, now })
  const at = (elements: ReturnType<typeof render>, id: string) => {
    const element = elements.find(item => item.id === id)
    assert(element?.type === 'text')
    return element
  }
  const working = { ...current, model: 'gpt-6.2-sol', effort: 'xhigh' }
  const sameDetail = { ...working, status: 'Tool' as const }
  const newDetail = { ...sameDetail, step: 'Reading files' }
  assert.equal(animation.update(frame(working), current.id, 0).nextAt, Infinity)
  const begin = animation.update(frame(sameDetail), current.id, 100)
  assert.notEqual(at(begin.elements, 'front.title').text, 'Tool')
  assert.deepEqual(at(begin.elements, 'front.detail'), at(frame(sameDetail), 'front.detail'))
  const midpoint = animation.update(frame(newDetail), current.id, 600)
  assert.match(at(midpoint.elements, 'front.title').text, /^To/)
  assert.equal(at(midpoint.elements, 'front.detail').text, '6.2-sol·xhigh')
  const faded = animation.update(frame(newDetail), current.id, 710)
  assert.equal(at(faded.elements, 'front.detail').text, 'Reading files')
  assert.notEqual(at(faded.elements, 'front.detail').color, '#FFFFFFFF')
  const resting = animation.update(frame(newDetail), current.id, 1100)
  assert.deepEqual(resting.elements, frame(newDetail))
  assert.equal(resting.nextAt, Infinity)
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
  const falling = fill(animation.update(compacted, 300).elements)
  assert(falling && falling.height < 13 && falling.height > 0)
  assert.notDeepEqual(falling.fill_colors, ['#FF6262FF'])
  assert.equal(fill(animation.update(compacted, 700).elements), undefined)

  const usage = { ...view, page: 'Usage' as const, quota: { at: now, rows: [{ id: 'five', label: '5 hour', remaining: 10 }] } }
  const renewed = { ...usage, quota: { at: now, rows: [{ ...usage.quota.rows[0], remaining: 100 }] } }
  assert.equal(fill(animation.update(usage, 0).elements)?.height, 1)
  const reset = animation.update(renewed, 100)
  assert(reset.elements.some(element => element.id === 'front.value' && element.type === 'text' && element.text === '100%'))
  const rising = fill(animation.update(renewed, 300).elements)
  assert(rising && rising.height > 1 && rising.height < 14)
  assert.notDeepEqual(rising.fill_colors, ['#69DC9FFF'])
  assert.deepEqual(fill(animation.update(renewed, 700).elements)?.fill_colors, ['#69DC9FFF'])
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
