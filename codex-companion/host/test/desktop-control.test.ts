import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmod, lstat, mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { DesktopControl, desktopDirectory, ensureDesktopDirectory, openDesktopRelay } from '../src/desktop-control.ts'
import { render } from '../src/display.ts'

const command = 'item/commandExecution/requestApproval'
const question = 'item/tool/requestUserInput'
const publicOption = { id: 'public', header: 'Direction', question: 'Where next?', isOther: true, isSecret: false, options: [{ label: 'Long path' }, { label: 'Short path' }] }

async function until<T>(probe: () => T | undefined | false): Promise<T> {
  const stop = performance.now() + 2_500
  while (performance.now() < stop) {
    const value = probe()
    if (value !== undefined && value !== false) return value
    await delay(5)
  }
  throw new Error('Timed out waiting for a Desktop relay update')
}

async function fixture(t: TestContext) {
  const home = await mkdtemp('/tmp/busy-desktop-test-')
  const responses: unknown[] = []
  const abort = new AbortController()
  const relays: Awaited<ReturnType<typeof openDesktopRelay>>[] = []
  const runners: Promise<void>[] = []
  t.after(async () => {
    abort.abort()
    await Promise.all(runners)
    await Promise.all(relays.map(relay => relay.close()))
    await rm(desktopDirectory(home), { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  })
  const start = async () => {
    const relay = await openDesktopRelay(home, line => responses.push(JSON.parse(line)))
    relays.push(relay)
    return relay
  }
  const relay = await start()
  return {
    home, relay, start, responses,
    connect(threadId: string) {
      const client = new DesktopControl(home, () => {})
      client.select(threadId)
      runners.push(client.run(abort.signal))
      return client
    },
    send(id: string | number, method = command, extra: Record<string, unknown> = {}) {
      relay.fromServer(JSON.stringify({ id, method, params: { threadId: 'live', turnId: 'turn', command: 'echo example', cwd: '/example', ...extra } }))
    },
    notify(method: string, params: Record<string, unknown> = {}) {
      relay.fromServer(JSON.stringify({ method, params: { threadId: 'live', ...params } }))
    },
  }
}

test('private listener preserves separate numeric and string IDs and settles the first response', async t => {
  const desktop = await fixture(t)
  const path = desktopDirectory(desktop.home)
  assert.equal((await lstat(path)).mode & 0o777, 0o700)
  assert.equal((await lstat(join(path, 'relay.sock'))).mode & 0o777, 0o600)
  await assert.rejects(openDesktopRelay(desktop.home, () => {}), { code: 'EADDRINUSE' })

  const client = desktop.connect('live')
  const other = desktop.connect('other')
  desktop.send(0)
  const numeric = await until(() => client.get()?.requests[0])
  assert.equal(numeric.id, 0)
  desktop.send('0')
  await until(() => client.get()?.requests.length === 2)
  await until(() => other.connected)
  assert.equal(client.get()?.requests[0], numeric)
  assert.deepEqual(other.get('other')?.requests, [])
  assert.equal(other.get('live'), undefined)
  await assert.rejects(other.reply(numeric, { decision: 'accept' }))
  await assert.rejects(client.reply({ ...numeric }, { decision: 'accept' }))
  await assert.rejects(client.reply(numeric, { decision: 'acceptForSession' }))

  await client.reply(numeric, { decision: 'accept' })
  assert.deepEqual(desktop.responses, [{ id: 0, result: { decision: 'accept' } }])
  desktop.notify('serverRequest/resolved', { requestId: 0 })
  assert.equal(desktop.relay.fromDesktop('{"id":0,"result":{"decision":"decline"}}'), false)
  assert.equal(desktop.relay.fromDesktop('{"id":0,"method":"model/list"}'), true)
  const stringId = client.get()?.requests[0]
  assert(stringId)
  assert.equal(stringId.id, '0')
  assert.equal(desktop.relay.fromDesktop('{"id":"0","error":{"code":1}}'), true)
  await until(() => client.get()?.requests.length === 0)
  await assert.rejects(client.reply(stringId, { decision: 'accept' }))
})

test('Desktop shows a live nested tool, then falls back when the item or turn finishes', async t => {
  const desktop = await fixture(t)
  const client = desktop.connect('live')
  const other = desktop.connect('other')
  const shell = { type: 'commandExecution', id: 'command', command: 'secret arguments', commandActions: [{ type: 'read' }] }
  const computer = { type: 'mcpToolCall', id: 'computer', server: 'mcp__cua_repl', tool: 'js' }
  desktop.notify('turn/started', { turn: { id: 'turn' } })
  desktop.notify('item/started', { turnId: 'turn', item: shell })
  await until(() => client.activeTool === 'Read files')
  await until(() => other.connected)
  assert.equal(other.activeTool, undefined)
  desktop.notify('item/started', { turnId: 'turn', item: computer })
  await until(() => client.activeTool === 'Computer use')
  const now = Date.now()
  const selected = { id: 'live', project: 'Fixture', status: 'Tool' as const, step: 'Code Mode', activityAt: now }
  const elements = render({ page: 'Overview', selected, chats: [selected], quotaOffset: 0, liveTool: client.activeTool, now })
  assert(elements.some(element => element.id === 'front.detail' && element.type === 'text' && element.text === 'Computer use'))
  assert(elements.some(element => element.id === 'back.line.1' && element.type === 'text' && element.text === 'Tool / Computer use'))
  desktop.notify('item/completed', { turnId: 'turn', item: computer })
  await until(() => client.activeTool === 'Read files')
  desktop.notify('turn/completed', { turn: { id: 'turn' } })
  desktop.notify('item/started', { turnId: 'turn', item: computer })
  await until(() => client.activeTool === undefined)
})

test('finite public options use exact answer labels and expiration clears timed questions', async t => {
  const desktop = await fixture(t)
  const client = desktop.connect('live')
  desktop.send('first', question, { questions: [publicOption], isBlocking: true, unrelated: 'discard this value' })
  desktop.send('secret', question, { questions: [{ ...publicOption, isSecret: true }] })
  desktop.send('free-text', question, { questions: [{ ...publicOption, options: null }] })
  desktop.send('stdin', command, { kind: 'writeStdin' })
  desktop.send('auth', 'account/chatgptAuthTokens/refresh')
  const request = await until(() => client.get()?.requests[0])
  assert.deepEqual(client.get()?.requests.map(({ id }) => id), ['first'])
  assert.equal(request.params.unrelated, undefined)
  await assert.rejects(client.reply(request, { answers: { public: { answers: ['short path'] } } }))
  await assert.rejects(client.reply(request, { answers: { public: { answers: ['Short path', 'Long path'] } } }))
  const result = { answers: { public: { answers: ['Short path'] } } }
  await client.reply(request, result)
  assert.deepEqual(desktop.responses, [{ id: 'first', result }])
  desktop.send('timed', question, { questions: [publicOption], isBlocking: false, autoResolutionMs: 300 })
  const timed = await until(() => client.get()?.requests.find(item => item.id === 'timed'))
  assert.equal(timed.params.isBlocking, false)
  await until(() => client.get()?.requests.length === 0)
  await assert.rejects(client.reply(timed, result))
})

test('resolution, selection, turn lifecycle and reconnection invalidate old handles', async t => {
  const desktop = await fixture(t)
  const client = desktop.connect('live')
  desktop.send('resolved')
  const resolved = await until(() => client.get()?.requests[0])
  desktop.notify('serverRequest/resolved', { requestId: resolved.id })
  await until(() => client.get()?.requests.length === 0)
  await assert.rejects(client.reply(resolved, { decision: 'accept' }))

  desktop.send('active')
  const active = await until(() => client.get()?.requests[0])
  client.select('other')
  assert.equal(client.get('live'), undefined)
  client.select('live')
  const resubscribed = await until(() => client.get()?.requests[0])
  assert.notEqual(active, resubscribed)
  await assert.rejects(client.reply(active, { decision: 'accept' }))
  desktop.notify('turn/completed', { turn: { id: 'turn' } })
  desktop.send('late')
  desktop.notify('turn/started', { turn: { id: 'next-turn' } })
  desktop.send('current', command, { turnId: 'next-turn' })
  const current = await until(() => client.get()?.requests.find(item => item.id === 'current'))
  assert.deepEqual(client.get()?.requests, [current])
  await assert.rejects(client.reply(resubscribed, { decision: 'accept' }))
  await desktop.relay.close()
  await until(() => !client.connected)
  const next = await desktop.start()
  next.fromServer(JSON.stringify({ id: current.id, method: command, params: current.params }))
  const reconnected = await until(() => client.get()?.requests[0])
  assert.equal(reconnected.id, current.id)
  assert.notEqual(reconnected, current)
  await assert.rejects(client.reply(current, { decision: 'accept' }))
  await client.reply(reconnected, { decision: 'decline' })
  assert.deepEqual(desktop.responses, [{ id: reconnected.id, result: { decision: 'decline' } }])
})

test('broker validates local replies independently of the host client', async t => {
  const desktop = await fixture(t)
  const peer = createConnection(join(desktopDirectory(desktop.home), 'relay.sock'))
  const reader = createInterface({ input: peer })
  t.after(() => peer.destroy())
  await once(peer, 'connect')
  desktop.send('hostile-payload')
  const getSnapshot = once(reader, 'line')
  peer.write('{"type":"select","threadId":"live","revision":1}\n')
  const [snapshot] = await getSnapshot
  const [{ token, request }] = JSON.parse(snapshot).requests
  const getAck = once(reader, 'line')
  peer.write(`${JSON.stringify({ type: 'reply', seq: 1, revision: 1, token, id: request.id, turnId: request.turnId, result: { decision: 'accept', extra: true } })}\n`)
  const [ack] = await getAck
  assert.deepEqual(JSON.parse(ack), { type: 'ack', seq: 1, ok: false })
  assert.deepEqual(desktop.responses, [])
})

test('refuses an unsafe relay directory instead of changing its permissions', async t => {
  const home = await mkdtemp('/tmp/busy-desktop-test-')
  const path = await ensureDesktopDirectory(home)
  t.after(async () => {
    await rm(path, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  })
  await chmod(path, 0o755)
  await assert.rejects(ensureDesktopDirectory(home), /mode 0700/)
  assert.equal((await lstat(path)).mode & 0o777, 0o755)
})

test('cross-chat attention follows resolution while request contents and plan stay scoped to the selected chat', async t => {
  const desktop = await fixture(t)
  const client = desktop.connect('other')
  desktop.send('approval')
  desktop.send('question', question, { threadId: 'other', questions: [publicOption] })
  desktop.notify('turn/plan/updated', { turnId: 'turn', plan: [{ step: 'Run checks', status: 'inProgress' }] })
  await until(() => client.attention(Date.now()).size === 2)
  assert.equal(client.attention(Date.now()).get('live'), 'Approval')
  assert.equal(client.attention(Date.now()).get('other'), 'Question')
  assert.equal(client.attention(Date.now() + 310_000).size, 0)
  assert.equal(client.plan, undefined)
  const original = client.get()?.requests[0]
  assert(original && original.id === 'question')
  client.select('live')
  await until(() => client.plan?.[0]?.step === 'Run checks')
  assert.equal(client.get()?.requests[0]?.id, 'approval')
  await assert.rejects(client.reply(original, { answers: {} }))
  desktop.notify('turn/plan/updated', { turnId: 'old', plan: [{ step: 'Stale', status: 'pending' }] })
  desktop.notify('serverRequest/resolved', { requestId: 'approval' })
  await until(() => client.attention(Date.now()).size === 1)
  assert.deepEqual(client.plan, [{ step: 'Run checks', status: 'in_progress' }])
  desktop.notify('turn/started', { turn: { id: 'next' } })
  await until(() => client.plan === undefined)
  assert.deepEqual(desktop.responses, [])
})

test('Desktop retains tools that started and ended before the next screen draw', async t => {
  const desktop = await fixture(t)
  const client = desktop.connect('live')
  await until(() => client.connected)
  desktop.send(1)
  await until(() => client.get()?.requests.length === 1)
  for (const type of ['fileChange', 'webSearch']) {
    const params = { item: { type, id: type }, turnId: 'turn' }
    desktop.notify('item/started', params)
    desktop.notify('item/completed', params)
  }
  desktop.notify('serverRequest/resolved', { requestId: 1 })
  await until(() => !client.get()?.requests.length)
  assert.equal(client.activeTool, undefined)
  assert.deepEqual(client.takeStartedTools(), ['Edit files', 'Web search'])
  assert.deepEqual(client.takeStartedTools(), [])
})

test('only the selected Desktop chat receives the short public summary heading as it streams', async t => {
  const desktop = await fixture(t)
  const client = desktop.connect('live')
  const other = desktop.connect('elsewhere')
  desktop.notify('turn/started', { turn: { id: 'turn' } })
  const delta = (delta: string) => desktop.notify('item/reasoning/summaryTextDelta', { turnId: 'turn', itemId: 'item', summaryIndex: 0, delta })
  delta('**Comparing ')
  delta('layouts**\n\nExtra details')
  await until(() => client.heading === 'Comparing layouts')
  await until(() => other.connected)
  assert.equal(other.heading, undefined)
  desktop.notify('item/reasoning/textDelta', { turnId: 'turn', itemId: 'item', delta: '**Ignored**' })
  desktop.notify('item/completed', { turnId: 'turn', item: { type: 'reasoning', id: 'item', summary: ['**Checking colors**\nExtra details'] } })
  await until(() => client.heading === 'Checking colors')
  desktop.notify('turn/completed', { turn: { id: 'turn' } })
  await until(() => !client.heading)
})
