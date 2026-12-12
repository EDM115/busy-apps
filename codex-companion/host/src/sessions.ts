import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createZstdDecompress } from 'node:zlib'
import { activityHeading } from './activity-heading.ts'
import { createChatMetadata } from './chat-metadata.ts'
import { codeModeLabel } from './code-mode.ts'
import { readPlan, type PlanStep } from './plan.ts'
import { toolLabel } from './tool-activity.ts'
import { normalizeQuota, number, object, string, type QuotaSample } from './usage.ts'

const MAX_SESSIONS = 24
const ACTIVE_FOR_MS = 5 * 60 * 1000

export type ChatStatus = 'Idle' | 'Working' | 'Tool' | 'Steered' | 'Question' | 'Approval' | 'Ended' | 'Stopped' | 'Error' | 'Stale'
export type AgentProgress = {
  plan?: PlanStep[]
  id: string
  name: string
  status: ChatStatus
  step?: string
  activityAt: number
}
export type Chat = {
  heading?: string
  steeredAt?: number
  recentTools?: { id: string, name: string, at: number }[]
  plan?: PlanStep[]
  id: string
  project: string
  projectKey?: string | null
  cwd?: string
  title?: string
  client?: string
  account?: string
  turnId?: string
  activityAt: number
  model?: string
  effort?: string
  tier?: string
  approval?: string
  reviewer?: string
  permissions?: string
  mode?: string
  context?: { used: number, capacity: number, at: number }
  quota?: QuotaSample
  status: ChatStatus
  step?: string
  agents?: readonly AgentProgress[]
}

type Session = {
  userSource?: 'event_msg' | 'response_item'
  helpers?: Map<string, string>
  chat: Chat
  offset: number
  size: number
  tools: Map<string, { status: 'Tool' | 'Question' | 'Approval', name: string }>
}

type Rollout = {
  chat: Chat
  offset: number
  agent?: { name: string, parentId?: string, rootId?: string }
}

type RolloutFile = {
  path: string
  compressed: boolean
  inode: number
  size: number
  mtime: number
  rollout?: Rollout | null
  session?: Session
}

type ReadableRollout = RolloutFile & { rollout: Rollout }

export function chatStatus(chat: Pick<Chat, 'status' | 'activityAt'>, now: number): ChatStatus {
  const active = ['Working', 'Tool', 'Steered', 'Question', 'Approval'].includes(chat.status)
  return active && now - chat.activityAt > ACTIVE_FOR_MS ? 'Stale' : chat.status
}

function parse(line: string): Record<string, unknown> {
  try { return object(JSON.parse(line)) } catch { return {} }
}

function projectName(path: unknown): string | undefined {
  const cwd = string(path)
  return cwd && basename(cwd.replaceAll('\\', '/'))
}

function simpleName(value: unknown): string | undefined {
  return string(value) ?? string(object(value).type) ?? string(object(value).id) ?? string(object(value).name)
}

function recordSettings(chat: Chat, settings: Record<string, unknown>) {
  chat.model = string(settings.model) ?? chat.model
  if ('effort' in settings || 'reasoning_effort' in settings) chat.effort = string(settings.effort ?? settings.reasoning_effort)
  if ('serviceTier' in settings || 'service_tier' in settings) chat.tier = string(settings.serviceTier ?? settings.service_tier)
  chat.approval = simpleName(settings.approvalPolicy ?? settings.approval_policy) ?? chat.approval
  chat.reviewer = simpleName(settings.approvalsReviewer ?? settings.approvals_reviewer) ?? chat.reviewer
  chat.permissions = simpleName(settings.activePermissionProfile ?? settings.permission_profile) ?? simpleName(settings.sandboxPolicy ?? settings.sandbox_policy) ?? chat.permissions
  chat.mode = simpleName(object(settings.collaborationMode ?? settings.collaboration_mode).mode) ?? chat.mode
}

function updateTools(session: Session) {
  const tools = [...session.tools.values()]
  const tool = tools.findLast(tool => tool.status === 'Question' || tool.status === 'Approval') ?? tools.at(-1)
  session.chat.status = tool?.status ?? 'Working'
  session.chat.step = tool?.name
}

function userInput(session: Session, source: Session['userSource'], at: number) {
  // Some CLI versions record both forms for the same input, count only one stream per turn
  if (session.userSource && session.userSource !== source) return
  const { chat } = session
  if ((session.userSource || chat.recentTools?.length) && (chat.status === 'Working' || chat.status === 'Tool')) chat.steeredAt = at
  session.userSource = source
}

function consume(session: Session, event: Record<string, unknown>) {
  const chat = session.chat
  const payload = object(event.payload)
  const at = Date.parse(string(event.timestamp) ?? '')
  if (!Number.isFinite(at)) return
  if (event.type === 'turn_context') {
    recordSettings(chat, payload)
    chat.turnId = string(payload.turn_id) ?? chat.turnId
  } else if (event.type === 'compacted') {
    chat.context = undefined
  } else if (event.type === 'event_msg') {
    switch (payload.type) {
      case 'thread_name_updated': chat.title = string(payload.thread_name ?? payload.name) ?? chat.title; break
      case 'thread_settings_applied': recordSettings(chat, object(payload.thread_settings)); break
      case 'task_started': case 'turn_started':
        session.userSource = undefined
        chat.steeredAt = undefined
        chat.plan = undefined
        chat.heading = undefined
        chat.recentTools = undefined
        session.tools.clear()
        updateTools(session)
        chat.turnId = string(payload.turn_id) ?? chat.turnId
        chat.mode = string(payload.collaboration_mode_kind) ?? chat.mode
        break
      case 'task_complete': case 'turn_complete': case 'turn_completed':
        session.tools.clear()
        chat.status = payload.error ? 'Error' : 'Ended'
        chat.step = undefined
        break
      case 'turn_aborted': case 'turn_interrupted':
        session.tools.clear()
        chat.status = 'Stopped'
        chat.step = undefined
        break
      case 'error':
        chat.status = 'Error'
        chat.step = undefined
        break
      case 'request_permissions': case 'exec_approval_request': case 'apply_patch_approval_request':
        chat.status = 'Approval'
        chat.step = undefined
        break
      case 'request_user_input':
        chat.status = 'Question'
        chat.step = undefined
        break
      case 'user_message':
        userInput(session, 'event_msg', at)
        break
      case 'plan_update': case 'plan_updated': case 'turn_plan_updated':
        chat.plan = readPlan(payload.plan) ?? chat.plan
        break
      case 'context_compacted': chat.context = undefined; break
      case 'token_count': {
        const info = object(payload.info)
        const capacity = number(info.model_context_window)
        const used = number(object(info.last_token_usage).total_tokens)
        if (capacity && capacity > 0 && used !== undefined && used >= 0) chat.context = { used, capacity, at }
        const rows = normalizeQuota(payload.rate_limits)
        if (rows.length) chat.quota = { rows, at }
        break
      }
    }
  } else if (event.type === 'response_item') {
    if (payload.type === 'reasoning') chat.heading = activityHeading(payload.summary) ?? chat.heading
    if (payload.type === 'message' && payload.role === 'user' && Array.isArray(payload.content)) {
      const input = payload.content.some(part => {
        if (object(part).type === 'input_image') return true
        const text = string(object(part).text)?.trim()
        return text && !/^(?:# AGENTS\.md instructions|<environment_context>|<hook_prompt|<turn_aborted>|<subagent_notification>)/.test(text)
      })
      if (input) userInput(session, 'response_item', at)
    }
    const id = string(payload.call_id)
    const name = string(payload.name)
    if (id && name && (payload.type === 'function_call' || payload.type === 'custom_tool_call')) {
      const question = /(?:^|[._])request_user_input(?:_async)?$/.test(name)
      const label = toolLabel(name, string(payload.namespace))
      const codeMode = label === 'Code Mode' && (name === 'exec' || name === 'functions.exec')
      const source = codeMode ? string(payload.input) ?? string(parse(string(payload.arguments) ?? '').code) : undefined
      if (name === 'update_plan' || name === 'functions.update_plan') {
        chat.plan = readPlan(parse(string(payload.arguments ?? payload.input) ?? '').plan) ?? chat.plan
      }
      const nested = source && codeModeLabel(source, plan => { chat.plan = plan }, session.helpers ??= new Map())
      const activity = nested ?? label
      if (activity !== 'Code Mode') {
        if (!question) chat.recentTools = [...(chat.recentTools ?? []).slice(-63), { id, name: activity, at }]
        session.tools.set(id, { status: question ? 'Question' : 'Tool', name: activity })
      }
      if (session.tools.size > 64) session.tools.delete(session.tools.keys().next().value!)
      updateTools(session)
    } else if (id && (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') && session.tools.delete(id)) {
      updateTools(session)
    }
  }
  chat.activityAt = Math.max(chat.activityAt, at)
}

function parseRollout(header: Buffer, offset: number): Rollout | null {
  const first = parse(header.toString('utf8'))
  const metadata = object(first.payload)
  const id = string(metadata.id)
  if (!id) return null
  const subagent = object(metadata.source).subagent
  const source = object(subagent)
  const spawn = object(source.thread_spawn)
  const parentId = string(metadata.parent_thread_id) ?? string(spawn.parent_thread_id)
  const spawned = 'thread_spawn' in source || (!subagent && metadata.thread_source === 'subagent')
  if (!spawned && (parentId || subagent || metadata.thread_source === 'guardian_review' || metadata.thread_source === 'memory_consolidation')) return null
  const origin = string(metadata.originator)
  const client = /desktop/i.test(origin ?? '') ? 'Desktop' : metadata.source === 'cli' || /codex[-_](?:tui|cli)/i.test(origin ?? '') ? 'CLI' : undefined
  const account = string(metadata.creator_account_id)
  const agentPath = string(metadata.agent_path) ?? string(spawn.agent_path)
  const nickname = string(metadata.agent_nickname) ?? string(spawn.agent_nickname)
  const role = string(metadata.agent_role ?? metadata.agent_type) ?? string(spawn.agent_role ?? spawn.agent_type)
  const name = agentPath?.replace(/^\/root\//, '').split('/').map(part => part.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())).join('/') || nickname || role || 'Subagent'
  const bornAt = Date.parse(string(metadata.timestamp ?? first.timestamp) ?? '')
  return {
    offset,
    chat: { id, cwd: string(metadata.cwd), title: string(metadata.thread_name ?? metadata.title), project: projectName(metadata.cwd) ?? 'Codex', client, account, activityAt: Number.isFinite(bornAt) ? bornAt : 0, status: 'Idle' },
    agent: spawned ? { name, parentId, rootId: string(metadata.session_id) } : undefined,
  }
}

async function* decodedChunks(path: string, size: number): AsyncGenerator<Buffer> {
  const source = createReadStream(path, { end: size - 1 })
  const decoder = createZstdDecompress({ chunkSize: 64 * 1024 })
  source.once('error', error => decoder.destroy(error))
  source.pipe(decoder)
  try {
    for await (const chunk of decoder) yield chunk
  } finally {
    source.destroy()
    decoder.destroy()
  }
}

// Only complete JSONL records advance the byte offset, including when a UTF-8 character spans two chunks
async function* records(path: string, size: number, compressed: boolean, start = 0) {
  if (!compressed && start >= size) return
  const chunks = compressed ? decodedChunks(path, size) : createReadStream(path, { start, end: size - 1 })
  const parts: Buffer[] = []
  let position = compressed ? 0 : start
  for await (const chunk of chunks) {
    let cursor = 0
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, cursor)) {
      const offset = position + end + 1
      if (offset > start) {
        const part = chunk.subarray(cursor, end)
        const line = parts.length ? Buffer.concat([...parts, part]) : part
        yield { line, offset }
      }
      parts.length = 0
      cursor = end + 1
    }
    if (cursor < chunk.length) parts.push(chunk.subarray(cursor))
    position += chunk.length
  }
}

async function readRollout(path: string, size: number, compressed: boolean): Promise<Rollout | null | undefined> {
  try {
    for await (const { line, offset } of records(path, size, compressed)) return parseRollout(line, offset)
  } catch { /* The rollout can disappear or be replaced while scanning */ }
}

async function readSession(entry: ReadableRollout) {
  const { path, size, rollout, compressed } = entry
  if (entry.session?.size === size) return
  const session: Session = entry.session ?? { offset: rollout.offset, size, tools: new Map(), chat: { ...rollout.chat } }
  try {
    for await (const { line, offset } of records(path, size, compressed, session.offset)) {
      consume(session, parse(line.toString('utf8')))
      session.offset = offset
    }
    session.size = size
    entry.session = session
  } catch (error) {
    if (!compressed && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function owningRoot(entry: ReadableRollout, ids: Map<string, ReadableRollout>): ReadableRollout | undefined {
  const agent = entry.rollout.agent
  if (!agent) return entry
  const root = agent.rootId && ids.get(agent.rootId)
  if (root && !root.rollout.agent) return root
  const seen = new Set([entry.rollout.chat.id])
  let current: ReadableRollout | undefined = entry
  while (current?.rollout.agent) {
    const parent = current.rollout.agent.parentId
    if (!parent || seen.has(parent)) return
    seen.add(parent)
    current = ids.get(parent)
  }
  return current
}

export function createSessionScanner(root: string) {
  let previous = new Map<string, RolloutFile>()
  const readMetadata = createChatMetadata(dirname(root))
  return async function scan(): Promise<Chat[]> {
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const paths = entries.filter(entry => entry.isFile() && /^rollout-.*\.jsonl(?:\.zst)?$/.test(entry.name)).map(entry => join(entry.parentPath, entry.name))
    const files = new Map<string, RolloutFile>()
    for (let index = 0; index < paths.length; index += 64) {
      await Promise.all(paths.slice(index, index + 64).map(async path => {
        const info = await stat(path).catch(() => undefined)
        if (!info?.size) return
        const { size, mtimeMs: mtime, ino: inode } = info
        const compressed = path.endsWith('.zst')
        const old = previous.get(path)
        const cached = old && inode === old.inode && ((!compressed && size > old.size) || (size === old.size && mtime === old.mtime)) ? old : undefined
        const rollout = cached?.rollout !== undefined ? cached.rollout : await readRollout(path, size, compressed)
        files.set(path, { path, compressed, size, mtime, inode, rollout, session: cached?.session })
      }))
    }
    const recent = [...files.values()].filter((file): file is ReadableRollout => Boolean(file.rollout)).sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
    const ids = new Map<string, ReadableRollout>()
    for (const file of recent) {
      if (file.compressed && files.get(file.path.slice(0, -4))?.rollout?.chat.id === file.rollout.chat.id) continue
      if (!ids.has(file.rollout.chat.id)) ids.set(file.rollout.chat.id, file)
    }

    const groups = new Map<ReadableRollout, ReadableRollout[]>()
    for (const file of ids.values()) {
      const owner = owningRoot(file, ids)
      if (!owner) continue
      let agents = groups.get(owner)
      if (!agents) {
        if (groups.size === MAX_SESSIONS) continue
        agents = []
        groups.set(owner, agents)
      }
      if (file !== owner) agents.push(file)
    }

    const selected = [...groups].flatMap(([owner, agents]) => [owner, ...agents])
    for (let index = 0; index < selected.length; index += 16) {
      await Promise.all(selected.slice(index, index + 16).map(readSession))
    }
    const retained = new Set(selected)
    for (const file of recent) if (!retained.has(file)) file.session = undefined
    previous = files

    return readMetadata([...groups].flatMap(([owner, children]) => {
      const chat = owner.session?.chat
      if (!chat) return []
      const agents = children.flatMap(child => {
        const name = child.rollout.agent?.name
        if (!name) return []
        const { id, status, step, activityAt, plan } = child.session?.chat ?? child.rollout.chat
        return [{ id, name, status, activityAt, ...(step && { step }), ...(plan && { plan }) }]
      })
      return [{ ...chat, ...(agents.length > 0 && { agents }) }]
    }))
  }
}
