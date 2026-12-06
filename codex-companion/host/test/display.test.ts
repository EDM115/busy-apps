import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { BusyBar } from '../src/busy.ts'
import { pages, render } from '../src/display.ts'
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
    ['Overview', 'Working', undefined, 'gpt-5.5 / high'],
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
  }
})

test('context fills as tokens are used while quota continues to show remaining allowance', () => {
  const quota = { at: now, rows: [{ id: 'weekly', label: 'Weekly', remaining: 75 }] }
  for (const used of [20, 95]) {
    const selected = { ...current, context: { used, capacity: 100, at: now } }
    const view = { chats: [selected], selected, quota, quotaOffset: 0, now }
    const overview = render({ ...view, page: 'Overview' })
    const context = render({ ...view, page: 'Context' })
    for (const [elements, id, dimension, size] of [[overview, 'front.first.value', 'height', 11], [overview, 'front.second.value', 'height', Math.round(14 * used / 100)], [context, 'front.meter.value', 'width', Math.round(52 * used / 100)], [context, 'back.context.value', 'width', Math.round(142 * used / 100)]] as const) {
      const meter = elements.find(element => element.id === id)
      assert(meter?.type === 'rectangle')
      assert.equal(meter[dimension], size)
      if (dimension === 'height') assert.equal(meter.y + meter.height, 15)
    }
    const meter = context.find(element => element.id === 'front.meter.value')
    assert(meter?.type === 'rectangle')
    assert.deepEqual(meter.fill_colors, [used === 95 ? '#FF6262FF' : '#69DC9FFF'])
  }
})

test('long details use native scrolling and a Start menu fits both displays', () => {
  const selected = { ...current, project: 'fixture-with-a-project-name-longer-than-the-front-display' }
  const view = { page: 'Chats', chats: [selected], selected, quotaOffset: 0, now } as const
  const detail = render(view).find(item => item.id === 'front.detail')
  assert(detail?.type === 'text' && detail.scroll_rate && detail.scroll_rate > 0)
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

test('a page change retires obsolete widgets in its draw request', async t => {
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
  await bar.draw(render({ ...view, page: 'Usage' }))
  assert.deepEqual(requests.map(request => request.method), ['POST', 'POST'])
  assert(requests[1].elements.some(element => element.id === 'front.first.value' && element.display_until === '1'))
  assert(requests[1].elements.some(element => element.id === 'back.title' && !element.display_until))
  assert(!requests[1].elements.some(element => element.id === 'front.bg' || element.id === 'front.logo'))
})
