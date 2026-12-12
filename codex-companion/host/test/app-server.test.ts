import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { AppServer } from '../src/app-server.ts'

type Message = { id?: number | string, method?: string, params?: Record<string, unknown>, result?: unknown }
const settings = { model: 'test-model', modelProvider: 'test-provider', serviceTier: null, effort: 'medium' }
const approval = { threadId: 'live-chat', turnId: 'live-turn', itemId: 'item', command: 'fixture' }

async function until<T>(read: () => T | undefined | false, label: string): Promise<T> {
  const end = Date.now() + 5_000
  while (Date.now() < end) {
    const value = read()
    if (value) return value
    await delay(5)
  }
  throw new Error('Timed out waiting for ' + label)
}

function send(peer: WebSocket, message: Message): void {
  peer.send(JSON.stringify(message))
}

async function fixture(t: TestContext) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const received: Message[] = []
  const peers: WebSocket[] = []
  const runners: { abort: AbortController, task: Promise<void> }[] = []
  const address = once(server, 'listening').then(() => server.address() as { port: number })
  t.after(async () => {
    for (const { abort } of runners) abort.abort()
    for (const peer of peers) peer.terminate()
    await Promise.all(runners.map(runner => runner.task))
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  server.on('connection', peer => {
    peers.push(peer)
    peer.on('message', raw => {
      const message = JSON.parse(raw.toString()) as Message
      received.push(message)
      const { id, params } = message
      let result: unknown = {}
      switch (message.method) {
        case 'thread/loaded/list':
          result = params?.cursor === 'next' ? { data: ['live-chat'], nextCursor: null } : { data: [], nextCursor: 'next' }
          break
        case 'thread/read':
          result = { thread: { id: params?.threadId, status: { type: 'active' } } }
          break
        case 'thread/resume':
          send(peer, { id: 'approval-1', method: 'item/commandExecution/requestApproval', params: approval })
          result = { ...settings, reasoningEffort: settings.effort, thread: { id: 'live-chat', status: { type: 'active' } }, initialTurnsPage: { data: [{ id: 'live-turn', status: 'inProgress' }] } }
          break
        case 'model/list':
          result = { data: [{ id: 'entry-id', model: 'test-model', displayName: 'Test Model', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }], serviceTiers: [{ id: 'fast', name: 'Fast' }] }] }
          break
        case 'thread/settings/update':
          send(peer, { method: 'thread/settings/updated', params: { threadId: 'live-chat', threadSettings: { ...settings, effort: params?.effort } } })
          break
      }
      if (id !== undefined && message.method) send(peer, { id, result })
    })
  })
  const endpoint = 'ws://127.0.0.1:' + (await address).port
  return {
    received,
    peers,
    start() {
      const client = new AppServer(endpoint, '/ignored', () => {})
      const abort = new AbortController()
      runners.push({ abort, task: client.run(abort.signal) })
      return client
    },
  }
}

test('replies only to a currently pending request from its own selected connection', async t => {
  const server = await fixture(t)
  const client = server.start()
  const other = server.start()
  client.select('live-chat')
  other.select('live-chat')
  const request = await until(() => client.get()?.requests[0], 'the replayed request')
  const otherRequest = await until(() => other.get()?.requests[0], 'the replay on the other connection')
  assert.equal(request.id, otherRequest.id)
  assert.throws(() => client.reply(otherRequest, { decision: 'accept' }))
  assert.throws(() => client.reply({ ...request }, { decision: 'accept' }))
  assert.equal(server.received.filter(message => message.id === 'approval-1' && message.result !== undefined).length, 0)
  client.reply(request, { decision: 'accept' })
  assert.throws(() => client.reply(request, { decision: 'accept' }))
  assert.deepEqual(await until(() => server.received.find(message => message.id === 'approval-1' && message.result !== undefined), 'the exact reply'), { id: 'approval-1', result: { decision: 'accept' } })

  for (const peer of server.peers) send(peer, { method: 'serverRequest/resolved', params: { threadId: 'live-chat', requestId: 'approval-1' } })
  await until(() => other.get()?.requests.length === 0, 'resolution on the second connection')
  assert.throws(() => other.reply(otherRequest, { decision: 'accept' }))
})

test('subscribes only to a loaded thread and sends settings patches using the current snapshot', async t => {
  const server = await fixture(t)
  const client = server.start()
  client.select('cold-chat')
  await until(() => server.received.some(message => message.method === 'thread/loaded/list' && message.params?.cursor === 'next'), 'both pages of loaded threads')
  assert(client.connected)
  assert.equal(client.get('cold-chat'), undefined)
  assert.equal(server.received.some(message => message.method === 'thread/resume'), false)

  client.select('live-chat')
  const chat = await until(() => {
    const liveChat = client.get('live-chat')
    return liveChat?.models.length ? liveChat : undefined
  }, 'the thread settings and catalog')
  assert.deepEqual(chat.models, [{ id: 'test-model', label: 'Test Model', efforts: ['medium', 'high'], tiers: [{ id: 'fast', label: 'Fast' }], defaultEffort: 'medium' }])
  assert(server.received.some(message => message.method === 'model/list' && message.params?.modelProvider === 'test-provider'))
  await client.update(chat.id, chat.settings, { effort: 'high' })
  await until(() => client.get(chat.id)?.settings.effort === 'high', 'the authoritative setting update')
  await assert.rejects(client.update(chat.id, chat.settings, { effort: 'medium' }))
  assert.deepEqual(server.received.filter(message => message.method === 'thread/settings/update').map(message => message.params), [{ threadId: 'live-chat', effort: 'high' }])

  client.select('cold-chat')
  assert.equal(client.get(chat.id), undefined)
  await until(() => server.received.some(message => message.method === 'thread/unsubscribe' && message.params?.threadId === chat.id), 'the previous thread unsubscribe')
})

test('turn completion and socket loss discard old request and interrupt handles', async t => {
  const server = await fixture(t)
  const client = server.start()
  client.select('live-chat')
  const request = await until(() => client.get()?.requests[0], 'the first connection approval')
  assert(client.get()?.turnId)
  await assert.rejects(client.interrupt('live-chat', 'wrong-turn'))
  await client.interrupt('live-chat', 'live-turn')
  assert.deepEqual(server.received.filter(message => message.method === 'turn/interrupt').map(message => message.params), [{ threadId: 'live-chat', turnId: 'live-turn' }])

  const peer = server.peers[0]
  send(peer, { method: 'turn/completed', params: { threadId: 'live-chat', turn: { id: 'live-turn' } } })
  await until(() => client.get()?.requests.length === 0, 'the completed turn')
  assert.throws(() => client.reply(request, { decision: 'accept' }))
  await assert.rejects(client.interrupt('live-chat', 'live-turn'))
  send(peer, { id: 'late', method: request.method, params: approval })
  peer.terminate()
  await until(() => !client.connected, 'the closed connection')
  assert.equal(client.get(), undefined)
  const newRequest = await until(() => client.get()?.requests[0], 'the replay on the replacement connection')
  assert.equal(newRequest.id, request.id)
  assert.throws(() => client.reply(request, { decision: 'accept' }))
  assert.equal(server.received.filter(message => message.result !== undefined).length, 0)
})

test('ignores unknown requests and refuses expired approvals', async t => {
  const server = await fixture(t)
  const client = server.start()
  client.select('live-chat')
  const request = await until(() => client.get()?.requests[0], 'the approval')
  const peer = server.peers[0]
  send(peer, { id: 'unknown', method: 'item/tool/call', params: approval })
  send(peer, { id: 'expired', method: request.method, params: { ...approval, startedAtMs: Date.now() - 300_001 } })
  send(peer, { method: 'thread/settings/updated', params: { threadId: 'live-chat', threadSettings: { ...settings, effort: 'high' } } })
  await until(() => client.get()?.settings.effort === 'high', 'the messages are processed')
  assert.deepEqual(client.get()?.requests.map(request => request.id), ['approval-1'])
  t.mock.timers.enable({ apis: ['Date'], now: request.expiresAt })
  assert.throws(() => client.reply(request, { decision: 'accept' }))
  assert.deepEqual(client.get()?.requests, [])
})

test('the default Unix endpoint initializes over the Codex home socket', { skip: process.platform === 'win32' }, async t => {
  const home = await mkdtemp('/tmp/busy-control-')
  const control = join(home, 'app-server-control')
  await mkdir(control)
  const http = createServer()
  const server = new WebSocketServer({ server: http })
  const received: Message[] = []
  const abort = new AbortController()
  let task: Promise<void> | undefined
  t.after(async () => {
    abort.abort()
    await task
    server.close()
    await new Promise<void>(resolve => http.close(() => resolve()))
    await rm(home, { recursive: true, force: true })
  })
  server.on('connection', peer => peer.on('message', raw => {
    const message = JSON.parse(raw.toString()) as Message
    received.push(message)
    if (message.method === 'initialize') send(peer, { id: message.id, result: {} })
  }))
  http.listen(join(control, 'app-server-control.sock'))
  await once(http, 'listening')
  const client = new AppServer('unix://', home, () => {})
  task = client.run(abort.signal)
  await until(() => received.find(message => message.method === 'initialized'), 'Unix socket initialization')
  assert.deepEqual(received[0].params?.capabilities, { experimentalApi: true, requestAttestation: false })
  assert(client.connected)
})

test('refuses remote WebSocket endpoints and embedded credentials', () => {
  for (const endpoint of ['ws://192.0.2.1:1234', 'ws://localhost:1234', 'ws://user:password@127.0.0.1:1234', 'unix://relative.sock']) {
    assert.throws(() => new AppServer(endpoint, '/ignored', () => {}))
  }
})

test('shared-server plan updates follow only the current thread and turn', async t => {
  const server = await fixture(t)
  const client = server.start()
  client.select('live-chat')
  await until(() => client.get()?.turnId, 'the current turn')
  const peer = server.peers[0]
  const plan = [{ step: 'Build', status: 'in_progress' }]
  send(peer, { method: 'turn/plan/updated', params: { ...approval, plan } })
  assert.deepEqual(await until(() => client.get()?.plan, 'the current plan'), plan)
  send(peer, { method: 'turn/plan/updated', params: { ...approval, turnId: 'previous', plan: [] } })
  send(peer, { method: 'turn/plan/updated', params: { ...approval, threadId: 'other', plan: [] } })
  send(peer, { method: 'serverRequest/resolved', params: { threadId: 'live-chat', requestId: 'approval-1' } })
  await until(() => client.get()?.requests.length === 0, 'request resolution')
  assert.deepEqual(client.get()?.plan, plan)
  send(peer, { method: 'turn/started', params: { threadId: 'live-chat', turn: { id: 'next' } } })
  await until(() => client.get()?.turnId === 'next', 'the following turn')
  assert.equal(client.get()?.plan, undefined)
})
