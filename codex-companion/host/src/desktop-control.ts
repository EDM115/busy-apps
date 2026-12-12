import { createHash } from 'node:crypto'
import { once } from 'node:events'
import type { Stats } from 'node:fs'
import { chmod, lstat, mkdir } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { updateHeading, type SummaryState } from './activity-heading.ts'
import type { CodexRequest } from './app-server.ts'
import { approvalChoices, questionPicker } from './control.ts'
import { itemToolLabel } from './tool-activity.ts'
import { readPlan, type PlanStep } from './plan.ts'
import { number, object } from './usage.ts'

type RequestId = CodexRequest['id']
type Prompt = { token: number, request: CodexRequest }
type Selection = { threadId?: string, revision: number }
type DesktopPeer = Selection & { last?: string }
type PendingReply = { request: CodexRequest, finish: (ok: boolean) => void }

type ObservedTurn = SummaryState & { id: string | null, expiresAt: number, tools: Map<string, string>, plan?: PlanStep[] }
type Attention = { threadId: string, status: 'Approval' | 'Question', expiresAt: number }

const COMMAND = 'item/commandExecution/requestApproval'
const FILE = 'item/fileChange/requestApproval'
const PERMISSIONS = 'item/permissions/requestApproval'
const QUESTION = 'item/tool/requestUserInput'
const REQUEST_LIFETIME = 5 * 60_000
const HISTORY_LIFETIME = 30 * 60_000
const MAX_HISTORY = 4_096
const MAX_REQUESTS = 16
const MAX_ACTIVE_TOOLS = 32
const MAX_PROMPT_BYTES = 96 * 1024
const MAX_SNAPSHOT_BYTES = (MAX_REQUESTS + 1) * MAX_PROMPT_BYTES
const MAX_REPLY_BYTES = 16 * 1024
const MAX_APP_PACKET = 16 * 1024 * 1024
const REPLY_TIMEOUT = 3_000
const RECONNECT_DELAY = 500

function bounded(value: unknown, length = 256): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= length ? value : undefined
}

function reviewText(value: unknown): string | undefined {
  const visible = bounded(value, 170)
  return visible && /^[\x20-\x7e]+$/.test(visible) ? visible : undefined
}

function requestId(value: unknown): RequestId | undefined {
  return (typeof value === 'string' && value.length <= 256) || (typeof value === 'number' && Number.isSafeInteger(value)) ? value : undefined
}

function packet(line: string): Record<string, unknown> {
  try { return object(JSON.parse(line)) } catch { return {} }
}

function readFrames(socket: Socket, limit: number, receive: (message: Record<string, unknown>) => void): void {
  let partial = ''
  socket.setEncoding('utf8').on('data', (chunk: string) => {
    let start = 0
    let end = chunk.indexOf('\n')
    while (end !== -1) {
      const line = partial + chunk.slice(start, end)
      if (Buffer.byteLength(line) > limit) { socket.destroy(); return }
      partial = ''
      receive(packet(line))
      if (socket.destroyed) return
      start = end + 1
      end = chunk.indexOf('\n', start)
    }
    partial += chunk.slice(start)
    if (Buffer.byteLength(partial) > limit) socket.destroy()
  })
}

function sendFrame(socket: Socket, frame: string): boolean {
  if (socket.destroyed || !socket.writable || socket.writableLength + Buffer.byteLength(frame) > 2 * MAX_SNAPSHOT_BYTES) {
    socket.destroy()
    return false
  }
  socket.write(`${frame}\n`)
  return true
}

export function desktopDirectory(codexHome: string): string {
  // Use the same short path for GUI and shell launches even with different TMPDIR values
  const key = createHash('sha256').update(resolve(codexHome)).digest('hex').slice(0, 20)
  return join('/tmp', `busy-bar-desktop-${process.getuid?.()}-${key}`)
}

function privateOwner(info: Stats, mode: number): boolean {
  return info.uid === process.getuid?.() && (info.mode & 0o7777) === mode
}

async function checkDirectory(directory: string): Promise<void> {
  const info = await lstat(directory)
  if (!info.isDirectory() || !privateOwner(info, 0o700)) throw new Error('Codex Desktop relay directory must be owned by this user with mode 0700')
}

export async function ensureDesktopDirectory(codexHome: string): Promise<string> {
  const directory = desktopDirectory(codexHome)
  try { await mkdir(directory, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  await checkDirectory(directory)
  return directory
}

function publicRequest(id: RequestId, method: string, threadId: string, turnId: string, raw: Record<string, unknown>, now: number): CodexRequest | undefined {
  const params: Record<string, unknown> = { threadId, turnId, itemId: bounded(raw.itemId) }
  let expiresAt = Math.min(now, number(raw.startedAtMs) ?? now) + REQUEST_LIFETIME
  if (method === QUESTION) {
    const questions = questionPicker({ id, method, threadId, turnId, params: raw, expiresAt })
    if (!questions || questions.some(question => !bounded(question.id))) return
    params.questions = questions.map(({ id, title, prompt, options }) => ({ id, header: title, question: prompt, isSecret: false, options }))
    params.isBlocking = raw.isBlocking === true
    const timer = number(raw.autoResolutionMs)
    if (timer !== undefined) expiresAt = Math.min(expiresAt, now + timer)
  } else {
    // An unreviewable reason must still prevent an allow decision
    if (raw.reason != null && (typeof raw.reason !== 'string' || raw.reason.trim())) params.reason = reviewText(raw.reason) ?? 'Reason unavailable\n'
    if (method === COMMAND) {
      if (raw.kind != null && raw.kind !== 'command' && raw.kind !== 'humanCommand') return
      params.kind = raw.kind
      params.command = reviewText(raw.command)
      params.cwd = reviewText(raw.cwd)
      if (raw.networkApprovalContext != null) {
        const network = object(raw.networkApprovalContext)
        params.networkApprovalContext = { host: reviewText(network.host), protocol: reviewText(network.protocol) }
      }
      if (raw.additionalPermissions != null) {
        const permissions = object(raw.additionalPermissions)
        if (raw.additionalPermissions !== permissions || Object.values(permissions).some(value => value != null)) params.additionalPermissions = { unreviewable: true }
      }
      if (raw.availableDecisions != null) {
        params.availableDecisions = Array.isArray(raw.availableDecisions)
          ? raw.availableDecisions.filter(value => value === 'accept' || value === 'decline' || value === 'cancel').slice(0, 3) : []
      }
    } else if (method === PERMISSIONS) {
      params.cwd = reviewText(raw.cwd)
      const permissions = object(raw.permissions)
      const network = object(permissions.network)
      const onlyNetwork = permissions.fileSystem == null && Object.keys(permissions).every(key => key === 'network' || key === 'fileSystem') &&
        network.enabled === true && Object.keys(network).length === 1
      params.permissions = onlyNetwork ? { network: { enabled: true } } : {}
    }
  }
  const request = { id, method, threadId, turnId, params, expiresAt }
  if (expiresAt > now && Buffer.byteLength(JSON.stringify(request)) <= MAX_PROMPT_BYTES && (method === QUESTION || approvalChoices(request).length)) return request
}

function supportedResult(request: CodexRequest, result: unknown): boolean {
  if (request.method !== QUESTION) return approvalChoices(request).some(choice => isDeepStrictEqual(choice.result, result))
  const questions = questionPicker(request)
  const wrapper = object(result)
  const answers = object(wrapper.answers)
  return Boolean(questions && Object.keys(wrapper).length === 1 && Object.keys(answers).length === questions.length && questions.every(question => {
    if (!Object.hasOwn(answers, question.id)) return false
    const answer = object(answers[question.id])
    const values = answer.answers
    return Object.keys(answer).length === 1 && Array.isArray(values) && values.length === 1 && question.options.some(option => option.label === values[0])
  }))
}

function retire<K>(history: Map<K, number>, key: K, now: number): void {
  if (history.size >= MAX_HISTORY && !history.has(key)) {
    const oldest = history.keys().next()
    if (!oldest.done) history.delete(oldest.value)
  }
  history.set(key, now + HISTORY_LIFETIME)
}

function prune<K>(history: Map<K, number>, now: number): void {
  for (const [key, expiresAt] of history) if (expiresAt <= now) history.delete(key)
}

export async function openDesktopRelay(codexHome: string, sendToCodex: (message: string) => void) {
  const directory = await ensureDesktopDirectory(codexHome)
  const path = join(directory, 'relay.sock')
  const peers = new Map<Socket, DesktopPeer>()
  const prompts = new Map<RequestId, Prompt>()
  const turns = new Map<string, ObservedTurn>()
  const completed = new Map<string, number>()
  const retired = new Map<RequestId, number>()
  const answeredByBar = new Map<RequestId, number>()
  let token = 0

  function publish(): void {
    const attention = [...prompts.values()].map(({ request }) => ({
      threadId: request.threadId, status: request.method === QUESTION ? 'Question' : 'Approval', expiresAt: request.expiresAt,
    }))
    for (const [socket, peer] of peers) {
      if (peer.revision < 0) continue
      const requests = peer.threadId ? [...prompts.values()].filter(prompt => prompt.request.threadId === peer.threadId) : []
      const turn = peer.threadId ? turns.get(peer.threadId) : undefined
      const tool = turn ? [...turn.tools.values()].at(-1) : undefined
      const frame = JSON.stringify({ type: 'snapshot', revision: peer.revision, threadId: peer.threadId, requests, tool, attention, plan: turn?.plan, heading: turn?.heading })
      if (peer.last !== frame && sendFrame(socket, frame)) peer.last = frame
    }
  }

  function discard(id: RequestId, now: number): void {
    prompts.delete(id)
    retire(retired, id, now)
  }

  function expire(now: number): void {
    let changed = false
    for (const [id, prompt] of prompts) if (prompt.request.expiresAt <= now) {
      discard(id, now)
      changed = true
    }
    for (const [id, turn] of turns) if (turn.expiresAt <= now) {
      turns.delete(id)
      if (turn.tools.size || turn.plan || turn.heading) changed = true
    }
    prune(completed, now)
    prune(retired, now)
    prune(answeredByBar, now)
    if (changed) publish()
  }

  function setTurn(threadId: string, id: string | null, now: number): ObservedTurn {
    const previous = turns.get(threadId)
    if (previous?.id === id) {
      previous.expiresAt = now + HISTORY_LIFETIME
      return previous
    }
    if (!turns.has(threadId) && turns.size >= MAX_HISTORY) {
      const oldest = turns.keys().next()
      if (!oldest.done) turns.delete(oldest.value)
    }
    const turn = { id, expiresAt: now + HISTORY_LIFETIME, tools: new Map<string, string>() }
    turns.set(threadId, turn)
    return turn
  }

  const server = createServer(socket => {
    socket.on('error', () => socket.destroy())
    if (peers.size >= 8) { socket.destroy(); return }
    const peer: DesktopPeer = { revision: -1 }
    peers.set(socket, peer)
    socket.once('close', () => peers.delete(socket))
    readFrames(socket, MAX_REPLY_BYTES, message => {
      const revision = number(message.revision)
      if (revision === undefined || !Number.isSafeInteger(revision)) return
      const now = Date.now()
      expire(now)
      if (message.type === 'select' && revision > peer.revision) {
        const threadId = bounded(message.threadId)
        if (message.threadId !== undefined && !threadId) return
        peer.threadId = threadId
        peer.revision = revision
        publish()
      } else if (message.type === 'reply' && Number.isSafeInteger(message.seq)) {
        const id = requestId(message.id)
        const prompt = id === undefined ? undefined : prompts.get(id)
        const request = prompt?.request
        let ok = false
        if (request && revision === peer.revision && request.threadId === peer.threadId && prompt.token === message.token &&
          request.turnId === turns.get(request.threadId)?.id && request.turnId === message.turnId &&
          answeredByBar.size < MAX_HISTORY && supportedResult(request, message.result)) {
          retire(answeredByBar, request.id, now)
          try {
            sendToCodex(JSON.stringify({ id: request.id, result: message.result }))
            discard(request.id, now)
            ok = true
          } catch { answeredByBar.delete(request.id) }
        }
        sendFrame(socket, JSON.stringify({ type: 'ack', seq: message.seq, ok }))
        if (ok) publish()
      }
    })
  })
  server.on('error', () => {})
  // Binding fails if another process owns the path, including an orphaned socket from a crash
  server.listen(path)
  await once(server, 'listening')
  try { await chmod(path, 0o600) } catch (error) {
    for (const socket of peers.keys()) socket.destroy()
    server.close()
    throw error
  }
  const timer = setInterval(() => expire(Date.now()), 250)
  timer.unref()
  let closing: Promise<void> | undefined

  return {
    fromServer(line: string): void {
      if (line.length > MAX_APP_PACKET) return
      const { id: wireId, method, params: wireParams } = packet(line)
      const params = object(wireParams)
      const threadId = bounded(params.threadId)
      if (!threadId) return
      const now = Date.now()
      const id = requestId(wireId)
      if (id !== undefined) {
        if (method !== COMMAND && method !== FILE && method !== PERMISSIONS && method !== QUESTION) return
        const turnId = bounded(params.turnId)
        if (!turnId) return
        expire(now)
        const active = turns.get(threadId)
        if ((active && active.id !== turnId) || completed.has(JSON.stringify([threadId, turnId])) || retired.has(id) || answeredByBar.has(id) || prompts.has(id)) return
        if (prompts.size >= MAX_REQUESTS) { discard(id, now); return }
        const request = publicRequest(id, method, threadId, turnId, params, now)
        if (!request) { discard(id, now); return }
        setTurn(threadId, turnId, now)
        prompts.set(id, { token: ++token, request })
      } else if (wireId === undefined) {
        const active = turns.get(threadId)?.id
        const turnId = bounded(object(params.turn).id)
        const scope = JSON.stringify([threadId, turnId])
        const status = object(params.status).type
        if (method === 'turn/plan/updated') {
          const plan = readPlan(params.plan)
          const planTurn = bounded(params.turnId)
          if (!plan || !planTurn || (turns.has(threadId) && active !== planTurn) || completed.has(JSON.stringify([threadId, planTurn]))) return
          setTurn(threadId, planTurn, now).plan = plan
        } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/completed' && object(params.item).type === 'reasoning') {
          const itemTurnId = bounded(params.turnId)
          if (!itemTurnId || (turns.has(threadId) && active !== itemTurnId) || completed.has(JSON.stringify([threadId, itemTurnId]))) return
          if (!updateHeading(setTurn(threadId, itemTurnId, now), method, params)) return
        } else if (method === 'item/started' || method === 'item/completed') {
          const itemTurnId = bounded(params.turnId)
          const item = object(params.item)
          const itemId = bounded(item.id)
          if (!itemTurnId || !itemId || (turns.has(threadId) && active !== itemTurnId) || completed.has(JSON.stringify([threadId, itemTurnId]))) return
          if (method === 'item/started') {
            const label = itemToolLabel(item)
            if (!label || label === 'Code Mode') return
            const { tools } = setTurn(threadId, itemTurnId, now)
            if (tools.size === MAX_ACTIVE_TOOLS && !tools.has(itemId)) {
              const oldest = tools.keys().next()
              if (!oldest.done) tools.delete(oldest.value)
            }
            tools.set(itemId, label)
          } else if (!turns.get(threadId)?.tools.delete(itemId)) return
        } else if (method === 'serverRequest/resolved') {
          const resolved = requestId(params.requestId)
          if (resolved === undefined) return
          const prompt = prompts.get(resolved)
          if (prompt && prompt.request.threadId !== threadId) return
          discard(resolved, now)
        } else if (method === 'turn/started' && turnId && !completed.has(scope)) {
          if (active && active !== turnId) retire(completed, JSON.stringify([threadId, active]), now)
          setTurn(threadId, turnId, now)
          for (const [id, prompt] of prompts) if (prompt.request.threadId === threadId && prompt.request.turnId !== turnId) discard(id, now)
        } else if (method === 'turn/completed' && turnId) {
          retire(completed, scope, now)
          if (!active || active === turnId) setTurn(threadId, null, now)
          for (const [id, prompt] of prompts) if (prompt.request.threadId === threadId && prompt.request.turnId === turnId) discard(id, now)
        } else if (method === 'thread/closed' || (method === 'thread/status/changed' && (status === 'notLoaded' || status === 'idle' || status === 'systemError'))) {
          if (active) retire(completed, JSON.stringify([threadId, active]), now)
          setTurn(threadId, null, now)
          for (const [id, prompt] of prompts) if (prompt.request.threadId === threadId) discard(id, now)
        } else return
      } else return
      publish()
    },
    fromDesktop(line: string): boolean {
      if (line.length > MAX_APP_PACKET) return true
      const message = packet(line)
      const id = requestId(message.id)
      if (id === undefined || Object.hasOwn(message, 'method') || (!Object.hasOwn(message, 'result') && !Object.hasOwn(message, 'error'))) return true
      if (answeredByBar.has(id)) return false
      if (prompts.has(id)) {
        discard(id, Date.now())
        publish()
      }
      return true
    },
    close(): Promise<void> {
      return closing ??= new Promise(resolve => {
        clearInterval(timer)
        for (const socket of peers.keys()) socket.destroy()
        server.close(() => resolve())
      })
    },
  }
}

export class DesktopControl {
  #directory: string
  #changed: () => void
  #socket?: Socket
  #selection: Selection = { revision: 0 }
  #requests = new Map<RequestId, Prompt>()
  #activeTool?: string
  #started: string[] = []
  #attention: Attention[] = []
  #plan?: PlanStep[]
  #heading?: string
  #nextReply = 0
  #pending = new Map<number, PendingReply>()

  constructor(codexHome: string, changed: () => void) {
    this.#directory = desktopDirectory(codexHome)
    this.#changed = changed
  }

  get connected(): boolean { return this.#socket?.writable === true && !this.#socket.destroyed }
  get activeTool(): string | undefined { return this.connected ? this.#activeTool : undefined }
  get heading() { return this.connected ? this.#heading : undefined }
  get plan() { return this.connected ? this.#plan : undefined }

  takeStartedTools() { return this.#started.splice(0) }

  attention(now: number) {
    const pending = new Map<string, Attention['status']>()
    if (this.connected) for (const item of this.#attention) {
      if (item.expiresAt > now && pending.get(item.threadId) !== 'Approval') pending.set(item.threadId, item.status)
    }
    return pending
  }

  select(threadId?: string): void {
    if (threadId === this.#selection.threadId) return
    this.#selection = { threadId, revision: this.#selection.revision + 1 }
    this.#reset()
    this.#sendSelection()
  }

  get(id = this.#selection.threadId): { id: string, requests: readonly CodexRequest[] } | undefined {
    if (id && id === this.#selection.threadId && this.connected) {
      const now = Date.now()
      return { id, requests: [...this.#requests.values()].flatMap(({ request }) => request.expiresAt > now ? [request] : []) }
    }
  }

  async reply(request: CodexRequest, result: unknown): Promise<void> {
    const socket = this.#socket
    const prompt = this.#requests.get(request.id)
    if (!socket || !this.connected || request.threadId !== this.#selection.threadId || prompt?.request !== request || request.expiresAt <= Date.now() ||
      [...this.#pending.values()].some(reply => reply.request === request) || !supportedResult(request, result)) throw new Error('This Codex request or decision is no longer available')
    const seq = ++this.#nextReply
    const frame = JSON.stringify({ type: 'reply', seq, revision: this.#selection.revision, id: request.id, turnId: request.turnId, token: prompt.token, result })
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { finish(false); socket.destroy() }, REPLY_TIMEOUT)
      const finish = (ok: boolean) => {
        clearTimeout(timeout)
        this.#pending.delete(seq)
        if (ok) resolve()
        else reject(new Error('Codex Desktop did not confirm the response'))
      }
      this.#pending.set(seq, { request, finish })
      if (!sendFrame(socket, frame)) finish(false)
    })
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let socket: Socket | undefined
      let abort: (() => void) | undefined
      try {
        await checkDirectory(this.#directory)
        const path = join(this.#directory, 'relay.sock')
        const info = await lstat(path)
        if (!info.isSocket() || !privateOwner(info, 0o600)) throw new Error('Codex Desktop relay socket must be owned by this user with mode 0600')
        if (signal.aborted) break
        const peer = socket = createConnection(path)
        abort = () => peer.destroy()
        signal.addEventListener('abort', abort, { once: true })
        peer.on('error', () => peer.destroy())
        readFrames(peer, MAX_SNAPSHOT_BYTES, message => this.#receive(peer, message))
        peer.once('connect', () => {
          this.#socket = peer
          this.#sendSelection()
          this.#changed()
        })
        await new Promise<void>(resolve => peer.once('close', () => resolve()))
      } catch { socket?.destroy() } finally {
        if (abort) signal.removeEventListener('abort', abort)
        if (socket && this.#socket === socket) {
          this.#socket = undefined
          this.#attention = []
          this.#reset()
        }
      }
      await delay(RECONNECT_DELAY, undefined, { signal }).catch(() => {})
    }
  }

  #sendSelection(): void {
    if (this.#socket) sendFrame(this.#socket, JSON.stringify({ type: 'select', ...this.#selection }))
  }

  #reset(): void {
    this.#requests.clear()
    this.#activeTool = undefined
    this.#started.length = 0
    this.#plan = undefined
    this.#heading = undefined
    for (const reply of this.#pending.values()) reply.finish(false)
    this.#changed()
  }

  #receive(socket: Socket, message: Record<string, unknown>): void {
    if (socket !== this.#socket) return
    if (message.type === 'ack' && typeof message.seq === 'number') {
      const reply = this.#pending.get(message.seq)
      if (!reply) return
      if (message.ok === true && this.#requests.get(reply.request.id)?.request === reply.request) {
        this.#requests.delete(reply.request.id)
        this.#changed()
      }
      reply.finish(message.ok === true)
    } else if (message.type === 'snapshot' && message.revision === this.#selection.revision && message.threadId === this.#selection.threadId && Array.isArray(message.requests)) {
      const previous = this.#requests
      const current = new Map<RequestId, Prompt>()
      for (const value of message.requests.slice(0, MAX_REQUESTS)) {
        const { token, request: rawRequest } = object(value)
        const { id: rawId, method, threadId, turnId, params, expiresAt: rawExpiry } = object(rawRequest)
        const id = requestId(rawId)
        const expiresAt = number(rawExpiry)
        if (id === undefined || typeof token !== 'number' || typeof method !== 'string' || typeof threadId !== 'string' || threadId !== this.#selection.threadId ||
          typeof turnId !== 'string' || expiresAt === undefined || expiresAt <= Date.now()) continue
        const existing = previous.get(id)
        current.set(id, existing?.token === token ? existing : { token, request: Object.freeze({ id, method, threadId, turnId, params: object(params), expiresAt }) })
      }
      const tool = bounded(message.tool, 80)
      const toolChanged = tool !== this.#activeTool
      if (tool && toolChanged) {
        if (this.#started.length >= 64) this.#started.shift()
        this.#started.push(tool)
      }
      const attention: Attention[] = []
      if (Array.isArray(message.attention)) for (const entry of message.attention.slice(0, MAX_REQUESTS)) {
        const { threadId, status, expiresAt } = object(entry)
        if (typeof threadId === 'string' && (status === 'Approval' || status === 'Question') && typeof expiresAt === 'number') attention.push({ threadId, status, expiresAt })
      }
      const plan = readPlan(message.plan)
      const heading = bounded(message.heading, 90)
      const contextChanged = heading !== this.#heading || !isDeepStrictEqual(attention, this.#attention) || !isDeepStrictEqual(plan, this.#plan)
      this.#heading = heading
      this.#attention = attention
      this.#plan = plan
      this.#requests = current
      this.#activeTool = tool
      if (contextChanged || toolChanged || current.size !== previous.size || [...current].some(([id, prompt]) => previous.get(id) !== prompt)) this.#changed()
    }
  }
}
