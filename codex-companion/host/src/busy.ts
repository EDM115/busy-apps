import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { setTimeout as sleep } from 'node:timers/promises'
import protobuf from 'protobufjs'
import type { Element } from './display.ts'

const application = 'app.edm115.codex'
const displayPath = '/api/display/draw'

// Input fields from the BUSY Bar state stream schema. Other fields are skipped by the decoder
const schema = protobuf.parse(`
  syntax = "proto3";
  message State { uint64 timestamp = 1; repeated Update updates = 2; }
  message Update { Input input = 11; }
  message Input {
    oneof event {
      Button buttonEvent = 1;
      Switch switchEvent = 2;
      Encoder encoderEvent = 3;
    }
  }
  message Button { int32 button = 1; int32 action = 2; }
  message Switch { int32 position = 1; }
  message Encoder { sint32 delta = 1; }
`).root.lookupType('State')

type WireInput = { buttonEvent?: { button: number, action: number }, switchEvent?: { position: number }, encoderEvent?: { delta: number } }
export type BarInput = { type: 'wheel', delta: number } | { type: 'button', key: 'ok' | 'back' } | { type: 'start', edge: 'press' | 'release', at: number } | { type: 'mode', position: number }

type TimedInput = { at: number, receivedAt: number }

export function heldStart(press: TimedInput, release: TimedInput): boolean {
  const deviceDuration = release.at - press.at
  const hostDuration = release.receivedAt - press.receivedAt
  // The HTTP input endpoint toggles both edges together; require a hold on both clocks
  return Number.isSafeInteger(press.at) && Number.isSafeInteger(release.at) && press.at > 0 && deviceDuration >= 700 && deviceDuration <= 8000 && hostDuration >= 650 && hostDuration <= 8500
}

export function decodeInputs(frame: Uint8Array): BarInput[] {
  const { timestamp, updates } = schema.decode(frame) as unknown as { timestamp: unknown, updates: { input?: WireInput }[] }
  const input: BarInput[] = []
  for (const { input: event } of updates) {
    if (event?.encoderEvent?.delta) input.push({ type: 'wheel', delta: event.encoderEvent.delta })
    else if (event?.switchEvent) input.push({ type: 'mode', position: event.switchEvent.position })
    else if (event?.buttonEvent?.button === 2 && (event.buttonEvent.action === 0 || event.buttonEvent.action === 1)) {
      input.push({ type: 'start', edge: event.buttonEvent.action === 0 ? 'press' : 'release', at: Number(timestamp) })
    } else if (event?.buttonEvent?.action === 1) {
      const key = (['ok', 'back'] as const)[event.buttonEvent.button]
      if (key) input.push({ type: 'button', key })
    }
  }
  return input
}

export class BusyBar {
  #base: URL
  #elements = new Map<string, Element>()
  #refreshNeeded = false
  #ownsDisplay = false
  #assetFiles?: Promise<Map<string, number>>
  constructor(base: URL) { this.#base = base }

  async isUSB(): Promise<boolean> {
    const result = await this.#request('/api/transport', 'GET')
    return result.ok && JSON.parse(result.body)?.type === 'usb'
  }

  #request(path: string | URL, method: 'GET' | 'POST' | 'DELETE', body?: string | Uint8Array) {
    const url = new URL(path, this.#base)
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const headers = body === undefined ? undefined : {
      'Content-Type': typeof body === 'string' ? 'application/json' : 'application/octet-stream',
      'Content-Length': typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength,
    }
    // Firmware 1.5.1 pads Content-Length, which Node's fetch can fail to read
    return new Promise<{ status: number, ok: boolean, body: string }>((resolve, reject) => {
      const request = send(url, { method, headers, signal: AbortSignal.timeout(3500) }, response => {
        const status = response.statusCode ?? 0
        let reply = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { reply += chunk })
        response.on('end', () => resolve({ status, ok: status >= 200 && status < 300, body: reply }))
        response.on('error', reject)
      })
      request.on('error', reject)
      request.end(body)
    })
  }

  async #listAssets(): Promise<Map<string, number>> {
    const endpoint = new URL('/api/storage/list', this.#base)
    endpoint.searchParams.set('path', `/ext/user_assets/${application}`)
    const result = await this.#request(endpoint, 'GET')
    if (!result.ok) return new Map()
    const { list } = JSON.parse(result.body) as { list: { name: string, size: number }[] }
    return new Map(list.map(item => [item.name, item.size]))
  }

  forgetAssets() {
    this.#assetFiles = undefined
  }

  async upload(bytes: Uint8Array, name = 'logo', extension: 'anim' | 'snd' = 'anim'): Promise<string> {
    const file = `codex-${name}-${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}.${extension}`
    const files = await (this.#assetFiles ??= this.#listAssets().catch(() => new Map()))
    // Assets are immutable: the device can reject overwriting an animation it is playing
    if (files.get(file) === bytes.byteLength) return file
    const endpoint = new URL('/api/assets/upload', this.#base)
    endpoint.search = new URLSearchParams({ application_name: application, file }).toString()
    const result = await this.#request(endpoint, 'POST', bytes)
    if (!result.ok) throw new Error(`${name} upload HTTP ${result.status}`)
    files.set(file, bytes.byteLength)
    return file
  }

  async draw(elements: Element[], { blink, refresh = false }: { blink?: string, refresh?: boolean } = {}): Promise<boolean> {
    const next = new Map(elements.map(element => [element.id, element]))
    // Firmware removes expired widgets during the same draw that updates the remaining widgets
    const expired = [...this.#elements.values()].filter(element => !next.has(element.id))
      .map(({ timeout: _timeout, ...element }) => ({ ...element, display_until: '1' }))
    const changed = refresh || this.#refreshNeeded ? elements : elements.filter(element => JSON.stringify(element) !== JSON.stringify(this.#elements.get(element.id)))
    if (!changed.length && !expired.length && !blink) return true
    // The draw must include a visible widget even when it only retires widgets or blinks
    const visible = changed.length ? changed : elements.slice(0, 1)
    this.#ownsDisplay = true
    this.#refreshNeeded = true
    for (const element of elements) this.#elements.set(element.id, element)
    const result = await this.#request(displayPath, 'POST', JSON.stringify({
      application_name: application, priority: 30, led_notification_color: blink, elements: [...expired, ...visible],
    }))
    if (result.status === 409) {
      this.#ownsDisplay = false
      this.#elements.clear()
      return false
    }
    if (!result.ok) throw new Error(`BUSY draw HTTP ${result.status}: ${result.body.slice(0, 160)}`)
    this.#elements = next
    this.#refreshNeeded = false
    return true
  }

  async clear(): Promise<void> {
    if (!this.#ownsDisplay) return
    const endpoint = new URL(displayPath, this.#base)
    endpoint.searchParams.set('application_name', application)
    const result = await this.#request(endpoint, 'DELETE')
    if (!result.ok && result.status !== 400 && result.status !== 409) throw new Error(`BUSY clear HTTP ${result.status}`)
    this.#ownsDisplay = false
    this.#elements.clear()
    this.#refreshNeeded = false
  }

  async play(path: string): Promise<void> {
    const result = await this.#request('/api/audio/play', 'POST', JSON.stringify({ application_name: application, path }))
    if (!result.ok) throw new Error(`BUSY audio HTTP ${result.status}`)
  }

  listen(signal: AbortSignal, receive: (event: BarInput) => void, connection: (online: boolean) => void): Promise<void> {
    return this.listenStatus(signal, packet => decodeInputs(packet).forEach(receive), connection)
  }

  async listenStatus(signal: AbortSignal, receive: (packet: Uint8Array) => void, connection: (online: boolean) => void): Promise<void> {
    const url = new URL('/api/status/ws', this.#base)
    url.protocol = this.#base.protocol === 'https:' ? 'wss:' : 'ws:'
    while (!signal.aborted) {
      await new Promise<void>(resolve => {
        const ws = new WebSocket(url)
        ws.binaryType = 'arraybuffer'
        const abort = () => { ws.close(); finish() }
        const timer = setTimeout(abort, 4000)
        function finish() {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          resolve()
        }
        signal.addEventListener('abort', abort, { once: true })
        ws.addEventListener('open', () => {
          clearTimeout(timer)
          connection(true)
          ws.send(JSON.stringify({ enable: true, send: 'all' }))
        })
        ws.addEventListener('message', ({ data }) => {
          if (!(data instanceof ArrayBuffer) || signal.aborted) return
          try { receive(new Uint8Array(data)) } catch { /* Skip malformed status packets */ }
        })
        ws.addEventListener('close', () => { connection(false); finish() })
      })
      await sleep(2000, undefined, { signal }).catch(() => undefined)
    }
  }
}
