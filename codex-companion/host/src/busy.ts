import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { setTimeout as sleep } from 'node:timers/promises'
import protobuf from 'protobufjs'
import WebSocket from 'ws'
import { barHeaders } from './device.ts'
import type { Element } from './display.ts'

const application = 'app.edm115.codex'
const displayPath = '/api/display/draw'
type DrawnElement = { element: Element, renewAt: number }

// Input fields from the BUSY Bar state stream schema. Other fields are skipped by the decoder
const schema = protobuf.parse(`
  syntax = "proto3";
  message State { fixed64 timestamp = 1; repeated Update updates = 2; }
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
export const startHoldDuration = 700
export const startHoldHostLimit = 8500

export function heldStart(press: TimedInput, release: TimedInput): boolean {
  const deviceDuration = release.at - press.at
  const hostDuration = release.receivedAt - press.receivedAt
  // The HTTP input endpoint toggles both edges together; require a hold on both clocks
  return Number.isSafeInteger(press.at) && Number.isSafeInteger(release.at) && press.at > 0 && deviceDuration >= startHoldDuration && deviceDuration <= 8000 && hostDuration >= 650 && hostDuration <= startHoldHostLimit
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
  #token?: string
  #elements = new Map<string, DrawnElement>()
  #refreshNeeded = false
  #drawGeneration = 0
  #ownsDisplay = false
  #assetFiles?: Promise<Map<string, number>>
  constructor(base: URL, token?: string) { this.#base = base; this.#token = token }

  async controlTransport(allowWifi: boolean): Promise<'usb' | 'wifi' | undefined> {
    const result = await this.#request('/api/transport', 'GET')
    if (!result.ok) return
    const type = JSON.parse(result.body)?.type
    if (type === 'usb') return 'usb'
    if (type !== 'wifi' || !allowWifi || !this.#token) return
    const endpoint = '/api/status/firmware'
    const anonymous = await this.#request(endpoint, 'GET', undefined, false)
    if (anonymous.status !== 403 && anonymous.status !== 401) return
    if ((await this.#request(endpoint, 'GET')).ok) return 'wifi'
  }

  #request(path: string | URL, method: 'GET' | 'POST' | 'DELETE', body?: string | Uint8Array, authenticate = true) {
    const url = new URL(path, this.#base)
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const content = body === undefined ? {} : {
      'Content-Type': typeof body === 'string' ? 'application/json' : 'application/octet-stream',
      'Content-Length': typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength,
    }
    const headers = { ...barHeaders(authenticate ? this.#token : undefined), ...content }
    // Firmware 1.5.1 pads Content-Length, which Node's fetch can fail to read
    return new Promise<{ status: number, ok: boolean, body: string }>((resolve, reject) => {
      // Allow large animation uploads to finish on Wi-Fi without slowing retries for ordinary draws
      const timeout = body instanceof Uint8Array ? 3500 + Math.ceil(body.byteLength / 128) : 3500
      const request = send(url, { method, headers, signal: AbortSignal.timeout(timeout) }, response => {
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

  invalidateDraw() {
    this.#refreshNeeded = true
    this.#drawGeneration++
  }

  get nextDrawAt(): number {
    if (this.#refreshNeeded) return 0
    let next = Infinity
    for (const { renewAt } of this.#elements.values()) next = Math.min(next, renewAt)
    return next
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

  async draw(elements: Element[], { blink, force = false }: { blink?: string, force?: boolean } = {}): Promise<boolean> {
    const now = Date.now()
    const generation = this.#drawGeneration
    const ids = new Set(elements.map(element => element.id))
    // Firmware removes expired widgets during the same draw that updates the remaining widgets
    const expired = [...this.#elements.values()].flatMap(({ element: { timeout: _timeout, ...element } }) => ids.has(element.id) ? [] : [{ ...element, display_until: '1' }])
    const changed = force || this.#refreshNeeded ? elements : elements.filter(element => {
      const previous = this.#elements.get(element.id)
      return !previous || now >= previous.renewAt || JSON.stringify(element) !== JSON.stringify(previous.element)
    })
    if (!changed.length && !expired.length && !blink) return true
    // The draw must include a visible widget even when it only retires widgets or blinks
    const visible = changed.length ? changed : elements.slice(0, 1)
    this.#ownsDisplay = true
    this.#refreshNeeded = true
    for (const element of visible) {
      const lifetime = element.timeout * 1000
      const renewAt = lifetime ? now + lifetime - Math.min(2000, lifetime / 4) : Infinity
      this.#elements.set(element.id, { element, renewAt })
    }
    const result = await this.#request(displayPath, 'POST', JSON.stringify({
      application_name: application, priority: 30, led_notification_color: blink, elements: [...expired, ...visible],
    }))
    if (result.status === 409) {
      this.#ownsDisplay = false
      this.#elements.clear()
      return false
    }
    if (!result.ok) throw new Error(`BUSY draw HTTP ${result.status}: ${result.body.slice(0, 160)}`)
    for (const id of this.#elements.keys()) if (!ids.has(id)) this.#elements.delete(id)
    this.#refreshNeeded = generation !== this.#drawGeneration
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
    // Firmware 1.5.1 authenticates the WebSocket upgrade using the query parameter
    if (this.#token) url.searchParams.set('x-api-token', this.#token)
    while (!signal.aborted) {
      await new Promise<void>(resolve => {
        const ws = new WebSocket(url, { handshakeTimeout: 4000, maxPayload: 128 * 1024, perMessageDeflate: false })
        ws.binaryType = 'arraybuffer'
        const abort = () => ws.terminate()
        function finish() {
          signal.removeEventListener('abort', abort)
          connection(false)
          resolve()
        }
        signal.addEventListener('abort', abort, { once: true })
        ws.once('close', finish)
        ws.on('error', () => { /* Close also fires on a failed handshake */ })
        if (signal.aborted) { abort(); return }
        ws.once('open', () => {
          connection(true)
          ws.send(JSON.stringify({ enable: true, send: 'all' }))
        })
        ws.on('message', data => {
          if (!(data instanceof ArrayBuffer) || signal.aborted) return
          try { receive(new Uint8Array(data)) } catch { /* Skip malformed status packets */ }
        })
      })
      await sleep(2000, undefined, { signal }).catch(() => undefined)
    }
  }
}
