import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'
import { BusyBar } from '../src/busy.ts'
import { readRearFrame } from '../src/screen-frames.ts'

test('Wi-Fi uses an HTTP header for REST and upgrade query authentication for the state stream', async () => {
  const token = 'wifi-fixture-pass'
  const received: { url?: string, token?: string | string[] }[] = []
  const server = createServer((request, response) => {
    received.push({ url: request.url, token: request.headers['x-api-token'] })
    if (request.url === '/api/transport') return response.end('{"type":"wifi"}')
    if (request.headers['x-api-token'] !== token) return response.writeHead(403).end()
    if (request.url === '/api/screen?display=1') return response.end(Buffer.alloc(6400, 3).toString('base64'))
    response.end('{}')
  })
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://fixture')
    const actual = url.searchParams.get('x-api-token')
    if (actual !== token || request.headers['x-api-token']) return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    received.push({ url: url.pathname, token: actual })
    sockets.handleUpgrade(request, socket, head, client => client.once('message', () => client.send(Buffer.from([9]))))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const url = new URL(`http://127.0.0.1:${address.port}`)
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), 3000)
  try {
    const bar = new BusyBar(url, token)
    assert.equal(await bar.controlTransport(true), 'wifi')
    assert.equal(await bar.controlTransport(false), undefined)
    assert.equal(await new BusyBar(url).controlTransport(true), undefined)
    assert.equal((await readRearFrame(url, stop.signal, token)).screen, 'back')
    let packet: number | undefined
    await bar.listenStatus(stop.signal, bytes => { packet = bytes[0]; stop.abort() }, () => {})
    assert.equal(packet, 9)
    assert(received.every(item => !item.url?.includes(token)))
    assert(received.some(item => item.url === '/api/status/ws' && item.token === token))
  } finally {
    clearTimeout(timer)
    stop.abort()
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
    server.close()
  }
})
