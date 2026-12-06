import { readFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { BusyBar } from './busy.ts'
import { decodeScreenFrames, readRearFrame, type ScreenFrame } from './screen-frames.ts'

const { values } = parseArgs({ options: { device: { type: 'string' }, port: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
if (values.help) {
  console.log('Usage: npm run stream -- [--device http://10.0.4.20] [--port 8787]')
} else {
  await serve().catch(error => {
    console.error(error instanceof Error ? error.message : 'Could not start the preview')
    process.exitCode = 1
  })
}

async function serve() {
  const device = new URL(values.device ?? 'http://10.0.4.20')
  if (!['http:', 'https:'].includes(device.protocol) || device.username || device.password) throw new Error('Use an HTTP(S) device URL without credentials')
  const port = Number(values.port ?? 8787)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a TCP port from 1 to 65535')

  const [page, script] = await Promise.all(['preview.html', 'preview.js'].map(file => readFile(new URL(`../web/${file}`, import.meta.url))))
  const bar = new BusyBar(device)
  const clients = new Set<ServerResponse>()
  const latest = new Map<ScreenFrame['screen'], string>()
  let capture: AbortController | undefined
  let online = false
  const status = () => `event: device\ndata: ${online ? 'online' : 'offline'}\n\n`

  function write(client: ServerResponse, event: string) {
    if (client.destroyed || client.writableNeedDrain) return
    if (!client.write(event)) client.once('drain', () => sendLatest(client))
  }

  function sendLatest(client: ServerResponse) {
    write(client, status())
    for (const event of latest.values()) write(client, event)
  }

  function publish(frame: ScreenFrame) {
    const event = `event: frame\ndata: ${JSON.stringify(frame)}\n\n`
    if (latest.get(frame.screen) === event) return
    latest.set(frame.screen, event)
    for (const client of clients) write(client, event)
  }

  async function captureRear(signal: AbortSignal) {
    // Firmware 1.5.1 only pushes front frames over its status WebSocket
    while (!signal.aborted) {
      const start = performance.now()
      let delay = 50
      try {
        const frame = await readRearFrame(device, signal)
        if (!signal.aborted) publish(frame)
      } catch {
        delay = 500
      }
      await sleep(Math.max(0, delay - (performance.now() - start)), undefined, { signal }).catch(() => undefined)
    }
  }

  function startCapture() {
    const controller = new AbortController()
    capture = controller
    void captureRear(controller.signal)
    void bar.listenStatus(controller.signal, packet => decodeScreenFrames(packet).filter(frame => frame.screen === 'front').forEach(publish), connected => {
      if (capture !== controller) return
      if (!connected) latest.delete('front')
      online = connected
      for (const client of clients) write(client, status())
    }).catch(error => console.error(`BUSY stream: ${(error as Error).message}`))
  }

  const server = createServer((request, response) => {
    if (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`) {
      response.writeHead(403).end()
      return
    }
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end()
      return
    }
    if (request.url === '/frames') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' })
      clients.add(response)
      sendLatest(response)
      if (!capture) startCapture()
      response.once('close', () => {
        clients.delete(response)
        if (clients.size === 0) {
          capture?.abort()
          capture = undefined
          online = false
          latest.clear()
        }
      })
    } else if (request.url === '/') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      }).end(page)
    } else if (request.url === '/preview.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(script)
    } else {
      response.writeHead(404).end()
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  console.log(`BUSY Bar preview at http://127.0.0.1:${port}`)
  function stop() {
    capture?.abort()
    for (const client of clients) client.end()
    server.close()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
