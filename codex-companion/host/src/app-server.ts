import { once } from 'node:events'
import { createConnection } from 'node:net'
import { isAbsolute, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket, { type ClientOptions } from 'ws'
import { updateHeading, type SummaryState } from './activity-heading.ts'
import { readPlan, type PlanStep } from './plan.ts'
import { number, object, string } from './usage.ts'

type RequestId = number | string
export type CodexRequest = { id: RequestId, method: string, threadId: string, turnId: string, params: Record<string, unknown>, expiresAt: number }
export type LiveSettings = { model: string, provider?: string, effort?: string, serviceTier?: string | null }
export type ControlModel = { id: string, label: string, efforts: readonly string[], tiers: readonly { id: string, label: string }[], defaultEffort?: string }
export type LiveChat = { id: string, settings: LiveSettings, models: readonly ControlModel[], turnId?: string, requests: readonly CodexRequest[], heading?: string, plan?: PlanStep[] }
type SettingsPatch = Partial<Pick<LiveSettings, 'model' | 'effort' | 'serviceTier'>>

const REQUEST_LIFETIME = 5 * 60_000
const RPC_TIMEOUT = 10_000
const POLL_INTERVAL = 1_500
const supportedRequests = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput'])

function endpointOptions(endpoint: string, codexHome: string): { url: string, socketPath?: string } {
  if (endpoint.startsWith('unix://')) {
    const socketPath = endpoint.slice('unix://'.length) || resolve(codexHome, 'app-server-control', 'app-server-control.sock')
    if (!isAbsolute(socketPath) || socketPath.includes('\0')) throw new Error('The Codex control socket path must be absolute')
    return { url: 'ws://localhost/', socketPath }
  }
  const url = URL.parse(endpoint)
  if (!url || url.protocol !== 'ws:' || url.username || url.password || url.hash || !/^(127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname)) {
    throw new Error('The Codex App Server endpoint must be a Unix socket or a numeric loopback WebSocket')
  }
  return { url: url.href }
}

function requestId(value: unknown): RequestId | undefined {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value)) ? value : undefined
}

function settingsFrom(packet: Record<string, unknown>, effort: unknown): LiveSettings | undefined {
  const model = string(packet.model)
  if (!model) return undefined
  return Object.freeze({ model, provider: string(packet.modelProvider), effort: string(effort), serviceTier: packet.serviceTier === null ? null : string(packet.serviceTier) })
}

function modelFrom(value: unknown): ControlModel | undefined {
  const model = object(value)
  const id = string(model.model) ?? string(model.id)
  if (!id || model.hidden === true) return undefined
  const efforts = Array.isArray(model.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts.map(value => string(object(value).reasoningEffort)).filter(value => value !== undefined)
    : []
  const tiers = Array.isArray(model.serviceTiers)
    ? model.serviceTiers.flatMap(value => {
      const tier = object(value)
      const id = string(tier.id)
      return id ? [{ id, label: string(tier.name) ?? id }] : []
    })
    : []
  return { id, label: string(model.displayName) ?? id, efforts, tiers, defaultEffort: string(model.defaultReasoningEffort) }
}

class Connection {
  readonly socket: WebSocket
  readonly opened: Promise<void>
  readonly closed: Promise<void>
  readonly retired = new Set<RequestId>()
  syncing = false
  #id = 0
  #pending = new Map<number, (error?: Error, result?: Record<string, unknown>) => void>()

  constructor(endpoint: ReturnType<typeof endpointOptions>, signal: AbortSignal, receive: (connection: Connection, value: Record<string, unknown>) => void) {
    const options: ClientOptions = { handshakeTimeout: RPC_TIMEOUT, perMessageDeflate: false, maxPayload: 8 * 1024 * 1024 }
    if (endpoint.socketPath) {
      const socketPath = endpoint.socketPath
      options.createConnection = () => createConnection(socketPath)
    }
    const socket = this.socket = new WebSocket(endpoint.url, options)
    const abort = () => socket.terminate()
    socket.on('error', () => socket.terminate())
    this.closed = new Promise(resolve => socket.once('close', () => {
      signal.removeEventListener('abort', abort)
      for (const finish of this.#pending.values()) finish(new Error('Codex App Server disconnected'))
      resolve()
    }))
    this.opened = Promise.race([
      once(socket, 'open').then(() => {}),
      this.closed.then(() => { throw new Error('Codex App Server disconnected before initialization') }),
    ])
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    socket.on('message', (raw, binary) => {
      if (binary) return
      let message: Record<string, unknown>
      try { message = object(JSON.parse(raw.toString())) } catch { return }
      if (typeof message.method === 'string') {
        receive(this, message)
      } else if (typeof message.id === 'number' && (Object.hasOwn(message, 'result') || message.error)) {
        this.#pending.get(message.id)?.(message.error ? new Error(string(object(message.error).message) ?? 'Codex App Server request failed') : undefined, object(message.result))
      }
    })
  }

  get open(): boolean { return this.socket.readyState === WebSocket.OPEN }

  send(message: Record<string, unknown>): void {
    if (!this.open) throw new Error('Codex App Server disconnected')
    this.socket.send(JSON.stringify(message), error => { if (error) this.socket.terminate() })
  }

  call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = ++this.#id
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        finish(new Error('Codex App Server request timed out'))
        this.socket.terminate()
      }, RPC_TIMEOUT)
      const finish = (error?: Error, result?: Record<string, unknown>) => {
        this.#pending.delete(id)
        clearTimeout(timeout)
        if (error) reject(error)
        else resolve(result ?? {})
      }
      this.#pending.set(id, finish)
      try { this.send({ id, method, params }) } catch (error) {
        finish(error instanceof Error ? error : new Error('Codex App Server request failed'))
      }
    })
  }
}

type Subscription = {
  id: string
  revision: number
  ready: boolean
  closed?: boolean
  settings?: LiveSettings
  models?: readonly ControlModel[]
  modelsRetryAt?: number
  turnId?: string | null
  completed: Set<string>
  requests: Map<RequestId, CodexRequest>
  summary?: SummaryState
  plan?: PlanStep[]
  updating?: boolean
  interrupting?: string
}

export class AppServer {
  #endpoint: ReturnType<typeof endpointOptions>
  #changed: () => void
  #connection?: Connection
  #selection?: string
  #revision = 0
  #subscription?: Subscription

  constructor(endpoint: string, codexHome: string, changed: () => void) {
    this.#endpoint = endpointOptions(endpoint, codexHome)
    this.#changed = changed
  }

  get connected(): boolean { return this.#connection?.open === true }

  select(id?: string): void {
    if (this.#selection === id) return
    this.#selection = id
    this.#revision++
    this.#changed()
    if (this.#connection) this.#startSync(this.#connection)
  }

  #active(id = this.#selection): Subscription | undefined {
    const subscription = this.#subscription
    if (this.connected && subscription?.ready && !subscription.closed && subscription.id === id && subscription.revision === this.#revision) return subscription
  }

  get(id = this.#selection): LiveChat | undefined {
    const subscription = this.#active(id)
    if (!subscription?.settings) return undefined
    const turnId = subscription.turnId ?? undefined
    return {
      id: subscription.id, settings: subscription.settings, models: subscription.models ?? [], turnId,
      plan: subscription.plan, heading: turnId ? subscription.summary?.heading : undefined,
      requests: [...subscription.requests.values()].filter(request => request.turnId === turnId && request.expiresAt > Date.now()),
    }
  }

  reply(request: CodexRequest, result: unknown): void {
    const connection = this.#connection
    const subscription = this.#active(request.threadId)
    if (result === undefined || !connection || !subscription || subscription.turnId !== request.turnId ||
      subscription.requests.get(request.id) !== request || request.expiresAt <= Date.now()) {
      throw new Error('This Codex request is no longer available')
    }
    connection.send({ id: request.id, result })
    connection.retired.add(request.id)
    subscription.requests.delete(request.id)
    this.#changed()
  }

  async update(id: string, expected: LiveSettings, patch: SettingsPatch): Promise<void> {
    const subscription = this.#active(id)
    const connection = this.#connection
    if (!connection || !subscription || subscription.settings !== expected || subscription.updating) throw new Error('Codex settings have changed')
    const { model, effort, serviceTier } = patch
    const target = subscription.models?.find(entry => entry.id === (model ?? expected.model))
    if ((model !== undefined && !target) || (effort !== undefined && !target?.efforts.includes(effort)) ||
      (typeof serviceTier === 'string' && !target?.tiers.some(tier => tier.id === serviceTier))) {
      throw new Error('The selected Codex setting is unavailable')
    }
    subscription.updating = true
    try {
      await connection.call('thread/settings/update', { threadId: id, model, effort, serviceTier })
    } finally {
      subscription.updating = false
    }
  }

  async interrupt(id: string, turnId: string): Promise<void> {
    const subscription = this.#active(id)
    const connection = this.#connection
    if (!connection || !subscription || subscription.turnId !== turnId || subscription.interrupting === turnId) throw new Error('This Codex turn is no longer available')
    subscription.interrupting = turnId
    try {
      await connection.call('turn/interrupt', { threadId: id, turnId })
    } catch (error) {
      if (subscription.interrupting === turnId) subscription.interrupting = undefined
      throw error
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let connection: Connection | undefined
      let timer: ReturnType<typeof setInterval> | undefined
      try {
        connection = new Connection(this.#endpoint, signal, (connection, message) => this.#receive(connection, message))
        await connection.opened
        await connection.call('initialize', {
          clientInfo: { name: 'busy_bar_codex_control', title: 'Busy Bar Codex Companion', version: '0.1.0' },
          capabilities: { experimentalApi: true, requestAttestation: false },
        })
        connection.send({ method: 'initialized' })
        this.#connection = connection
        this.#changed()
        this.#startSync(connection)
        const owner = connection
        timer = setInterval(() => this.#startSync(owner), POLL_INTERVAL)
        await connection.closed
      } catch {
        connection?.socket.terminate()
        await connection?.closed
      } finally {
        clearInterval(timer)
        if (connection && this.#connection === connection) {
          this.#connection = undefined
          this.#subscription = undefined
          this.#changed()
        }
      }
      await delay(POLL_INTERVAL, undefined, { signal }).catch(() => {})
    }
  }

  #startSync(connection: Connection): void {
    if (connection.syncing || !connection.open || this.#connection !== connection) return
    connection.syncing = true
    const revision = this.#revision
    void this.#sync(connection, revision).catch(() => connection.socket.terminate()).finally(() => {
      connection.syncing = false
      if (revision !== this.#revision) this.#startSync(connection)
    })
  }

  async #sync(connection: Connection, revision: number): Promise<void> {
    const id = this.#selection
    let subscription = this.#subscription
    if (subscription && (subscription.revision !== revision || subscription.closed)) {
      // Wait until the previous subscription is removed before attaching another thread
      await connection.call('thread/unsubscribe', { threadId: subscription.id })
      if (this.#connection !== connection) return
      this.#subscription = subscription = undefined
    }
    if (!id || this.#revision !== revision) return

    if (!subscription) {
      const loaded = await this.#isLoaded(connection, id, revision)
      if (!loaded || this.#connection !== connection || this.#revision !== revision) return
      subscription = { id, revision, ready: false, completed: new Set(), requests: new Map() }
      this.#subscription = subscription
      const result = await connection.call('thread/resume', { threadId: id, excludeTurns: true, initialTurnsPage: { limit: 1, itemsView: 'summary' } })
      if (this.#connection !== connection || subscription.closed || this.#revision !== revision) return
      const thread = object(result.thread)
      if (thread.id !== id || object(thread.status).type === 'notLoaded') throw new Error('Codex thread is unavailable')
      subscription.settings ??= settingsFrom(result, result.reasoningEffort)
      if (!subscription.settings) throw new Error('Codex thread settings are unavailable')
      if (subscription.turnId === undefined) {
        const page = object(result.initialTurnsPage)
        const turn = object(Array.isArray(page.data) ? page.data[0] : undefined)
        const turnId = string(turn.id)
        subscription.turnId = turn.status === 'inProgress' && turnId && !subscription.completed.has(turnId) ? turnId : null
      }
      subscription.ready = true
      this.#changed()
    }

    let expired = false
    for (const [id, request] of subscription.requests) {
      if (request.expiresAt > Date.now()) continue
      connection.retired.add(id)
      subscription.requests.delete(id)
      expired = true
    }
    if (expired) this.#changed()

    const provider = subscription.settings?.provider
    if (subscription.models !== undefined || (subscription.modelsRetryAt ?? 0) > Date.now()) return
    const models = await this.#models(connection, provider, subscription).catch(() => undefined)
    if (this.#subscription !== subscription || subscription.closed || this.#revision !== revision || subscription.settings?.provider !== provider) return
    if (models) {
      subscription.models = models
      this.#changed()
    } else {
      subscription.modelsRetryAt = Date.now() + 30_000
    }
  }

  async #isLoaded(connection: Connection, id: string, revision: number): Promise<boolean> {
    const seen = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await connection.call('thread/loaded/list', { cursor })
      if (Array.isArray(page.data) && page.data.includes(id)) return true
      cursor = string(page.nextCursor)
      if (!cursor || seen.has(cursor) || this.#revision !== revision) return false
      seen.add(cursor)
    } while (cursor)
    return false
  }

  async #models(connection: Connection, provider: string | undefined, subscription: Subscription): Promise<ControlModel[] | undefined> {
    const models = new Map<string, ControlModel>()
    const seen = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await connection.call('model/list', { modelProvider: provider, cursor })
      if (this.#subscription !== subscription || subscription.closed || this.#revision !== subscription.revision) return undefined
      if (Array.isArray(page.data)) {
        for (const value of page.data) {
          const model = modelFrom(value)
          if (model) models.set(model.id, model)
        }
      }
      cursor = string(page.nextCursor)
      if (!cursor || seen.has(cursor)) break
      seen.add(cursor)
    } while (cursor)
    return [...models.values()]
  }

  #receive(connection: Connection, message: Record<string, unknown>): void {
    const subscription = this.#subscription
    const params = object(message.params)
    if (this.#connection !== connection || !subscription || subscription.closed || subscription.revision !== this.#revision || params.threadId !== subscription.id) return
    const method = string(message.method)
    if (!method) return
    if (Object.hasOwn(message, 'id')) {
      const id = requestId(message.id)
      const turnId = string(params.turnId)
      if (id === undefined || !supportedRequests.has(method) || !turnId || subscription.completed.has(turnId) || connection.retired.has(id) || subscription.requests.has(id)) return
      const now = Date.now()
      const expiresAt = Math.min(now, number(params.startedAtMs) ?? now) + REQUEST_LIFETIME
      if (expiresAt <= now) return
      subscription.requests.set(id, Object.freeze({ id, method, threadId: subscription.id, turnId, params, expiresAt }))
    } else {
      const turnId = string(object(params.turn).id)
      const status = object(params.status).type
      switch (method) {
        case 'serverRequest/resolved': {
          const request = requestId(params.requestId)
          if (request === undefined) return
          connection.retired.add(request)
          if (!subscription.requests.delete(request)) return
          break
        }
        case 'thread/settings/updated': {
          const source = object(params.threadSettings)
          const settings = settingsFrom(source, source.effort)
          const previous = subscription.settings
          if (!settings || (previous?.model === settings.model && previous.provider === settings.provider && previous.effort === settings.effort && previous.serviceTier === settings.serviceTier)) return
          subscription.settings = settings
          if (previous?.provider !== settings.provider) {
            subscription.models = undefined
            subscription.modelsRetryAt = undefined
          }
          break
        }
        case 'item/reasoning/summaryTextDelta':
        case 'item/completed':
          if (!subscription.turnId || params.turnId !== subscription.turnId || !updateHeading(subscription.summary ??= {}, method, params)) return
          break
        case 'turn/plan/updated':
          if (!subscription.turnId || params.turnId !== subscription.turnId) return
          subscription.plan = readPlan(params.plan)
          break
        case 'turn/started':
          if (!turnId || subscription.completed.has(turnId)) return
          subscription.plan = undefined
          subscription.summary = undefined
          subscription.turnId = turnId
          for (const [id, request] of subscription.requests) if (request.turnId !== turnId) subscription.requests.delete(id)
          break
        case 'turn/completed':
          if (!turnId) return
          subscription.completed.add(turnId)
          if (subscription.turnId === turnId) subscription.turnId = null
          for (const [id, request] of subscription.requests) if (request.turnId === turnId) subscription.requests.delete(id)
          break
        case 'thread/status/changed':
          if (status === 'notLoaded') {
            subscription.closed = true
            subscription.requests.clear()
          } else if (status === 'idle' || status === 'systemError') {
            if (subscription.turnId) subscription.completed.add(subscription.turnId)
            subscription.turnId = null
            subscription.requests.clear()
          } else return
          break
        case 'thread/closed':
          subscription.closed = true
          subscription.requests.clear()
          break
        default:
          return
      }
    }
    if (subscription.ready) this.#changed()
  }
}
