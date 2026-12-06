import { readdir, stat, open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { normalizeQuota, number, object, string, type QuotaSample } from './usage.ts'

const MAX_SESSIONS = 24
const MAX_READ = 2 * 1024 * 1024
const ACTIVE_FOR_MS = 5 * 60 * 1000

export type ChatStatus = 'Idle' | 'Working' | 'Tool' | 'Question' | 'Approval' | 'Ended' | 'Stopped' | 'Error' | 'Stale'
export type Chat = {
  id: string
  project: string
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
}

type Session = {
  chat: Chat
  offset: number
  inode: number
  size: number
  mtime: number
  tools: Map<string, { status: 'Tool' | 'Question' | 'Approval', name: string }>
}

export function chatStatus(chat: Chat, now: number): ChatStatus {
  const active = ['Working', 'Tool', 'Question', 'Approval'].includes(chat.status)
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
  chat.project = projectName(settings.cwd) ?? chat.project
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
      case 'thread_settings_applied': recordSettings(chat, object(payload.thread_settings)); break
      case 'task_started': case 'turn_started':
        session.tools.clear()
        updateTools(session)
        chat.turnId = string(payload.turn_id) ?? chat.turnId
        chat.mode = string(payload.collaboration_mode_kind) ?? chat.mode
        break
      case 'task_complete': case 'turn_complete': case 'turn_completed':
        session.tools.clear()
        chat.status = 'Ended'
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
    const id = string(payload.call_id)
    const name = string(payload.name)
    if (id && name && (payload.type === 'function_call' || payload.type === 'custom_tool_call')) {
      const question = /(?:^|[._])request_user_input(?:_async)?$/.test(name)
      session.tools.set(id, { status: question ? 'Question' : 'Tool', name: name.replace(/^(functions\.|mcp__)/, '') })
      if (session.tools.size > 64) session.tools.delete(session.tools.keys().next().value!)
      updateTools(session)
    } else if (id && (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') && session.tools.delete(id)) {
      updateTools(session)
    }
  }
  chat.activityAt = Math.max(chat.activityAt, at)
}

export function createSessionScanner(root: string) {
  const previous = new Map<string, Session>()
  return async function scan(): Promise<Chat[]> {
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const paths = entries.filter(entry => entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)).map(entry => join(entry.parentPath, entry.name))
    const recent: { path: string, size: number, mtimeMs: number, ino: number }[] = []
    for (let index = 0; index < paths.length; index += 64) {
      await Promise.all(paths.slice(index, index + 64).map(async path => {
        const info = await stat(path).catch(() => undefined)
        if (info?.size) recent.push({ path, size: info.size, mtimeMs: info.mtimeMs, ino: info.ino })
      }))
    }
    recent.sort((a, b) => b.mtimeMs - a.mtimeMs)
    const chats: Chat[] = []
    const retained = new Set<string>()
    for (const { path, size, mtimeMs, ino } of recent) {
      if (chats.length >= MAX_SESSIONS) break
      retained.add(path)
      let session = previous.get(path)
      if (!session || session.size > size || session.inode !== ino || (session.size === size && session.mtime !== mtimeMs)) {
        previous.delete(path)
        session = undefined
      }
      if (session?.size === size) {
        chats.push(session.chat)
        continue
      }
      const file = await open(path, 'r').catch(() => undefined)
      if (!file) continue
      try {
        if (!session) {
          const header = Buffer.alloc(Math.min(size, 512 * 1024))
          const { bytesRead } = await file.read(header, 0, header.length, 0)
          const firstLine = header.subarray(0, bytesRead).indexOf(10)
          if (firstLine < 0) continue
          const metadata = object(parse(header.toString('utf8', 0, firstLine)).payload)
          const id = string(metadata.id)
          if (!id || metadata.parent_thread_id || object(metadata.source).subagent) continue
          const origin = string(metadata.originator)
          const client = /desktop/i.test(origin ?? '') ? 'Desktop' : metadata.source === 'cli' || /codex[-_](?:tui|cli)/i.test(origin ?? '') ? 'CLI' : undefined
          const account = string(metadata.creator_account_id)
          session = { offset: firstLine + 1, inode: ino, size, mtime: mtimeMs, tools: new Map(), chat: { id, project: projectName(metadata.cwd) ?? 'Codex', client, account, activityAt: 0, status: 'Idle' } }
        }
        const start = Math.max(session.offset, size - MAX_READ)
        const tail = Buffer.alloc(Math.max(0, size - start))
        const { bytesRead } = await file.read(tail, 0, tail.length, start)
        const data = tail.subarray(0, bytesRead)
        const first = start === session.offset ? 0 : data.indexOf(10) + 1
        const last = data.lastIndexOf(10)
        if (last >= 0 && first <= last) {
          for (const line of data.toString('utf8', first, last).split('\n')) consume(session, parse(line))
        }
        if (last >= 0) session.offset = start + last + 1
        session.size = size
        session.mtime = mtimeMs
        previous.set(path, session)
        chats.push(session.chat)
      } finally {
        await file.close()
      }
    }
    for (const path of previous.keys()) if (!retained.has(path)) previous.delete(path)
    return chats
  }
}
