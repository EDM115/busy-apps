import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Chat } from './sessions.ts'
import { object, string } from './usage.ts'

type Row = Record<string, unknown>
type Project = { id: string, name: string, roots: string[] }

function readWhenChanged<T>(parse: (text: string) => T) {
  let version: string | undefined
  let value: T | undefined
  return async (path: string) => {
    try {
      const { ino, size, mtimeMs } = await stat(path)
      const next = `${ino}:${size}:${mtimeMs}`
      if (next !== version) {
        value = parse(await readFile(path, 'utf8'))
        version = next
      }
      return value
    } catch { return undefined }
  }
}

function titles(text: string) {
  const found = new Map<string, string>()
  for (const line of text.split('\n')) {
    try {
      const row = object(JSON.parse(line))
      const id = string(row.id)
      const title = string(row.thread_name)
      if (id && title) found.set(id, title)
    } catch { /* The writer may still be appending the last line */ }
  }
  return found
}

function folder(value: unknown): string | undefined {
  const path = string(value)?.replaceAll('\\', '/').replace(/\/+$/, '')
  if (!path || /^[A-Za-z]:$/.test(path)) return
  return /^[A-Za-z]:\//.test(path) ? path.toLowerCase() : path
}

function desktopProjects(text: string) {
  const state = object(JSON.parse(text))
  const projects = new Map<string, Project>()
  for (const [id, raw] of Object.entries(object(state['local-projects']))) {
    const project = object(raw)
    const name = string(project.name)
    if (name) projects.set(id, { id, name, roots: (Array.isArray(project.rootPaths) ? project.rootPaths : []).flatMap(path => folder(path) ?? []) })
  }
  const assignments = object(state['thread-project-assignments'])
  const projectless = new Set(Array.isArray(state['projectless-thread-ids']) ? state['projectless-thread-ids'] : [])
  const hints = Object.entries(state).filter(([key]) => key.startsWith('electron-owner-value:thread-workspace-root-hints:')).map(([, hints]) => object(hints))
  return { projects, assignments, projectless, hints }
}

async function stateRows(home: string, ids: string[]) {
  const paths = (await readdir(home).catch(() => []))
    .map(name => ({ name, version: Number(/^state_(\d+)\.sqlite$/.exec(name)?.[1]) }))
    .filter(file => Number.isFinite(file.version)).sort((a, b) => b.version - a.version)
  const threads = new Map<string, Row>()
  const projects = new Map<string, Project>()
  if (!paths.length || !ids.length) return { threads, projects }
  const { DatabaseSync } = await import('node:sqlite')
  for (const file of paths) {
    try {
      const db = new DatabaseSync(join(home, file.name), { readOnly: true })
      try {
        const available = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name))
        if (!available.has('id')) continue
        const columns = ['id', 'name', 'title', 'preview', 'project_id'].filter(column => available.has(column))
        const selected = db.prepare(`SELECT ${columns.join(', ')} FROM threads WHERE id IN (SELECT value FROM json_each(?))`)
        for (const row of selected.all(JSON.stringify(ids))) if (typeof row.id === 'string') threads.set(row.id, row)
        const hasProjects = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get()
        if (hasProjects) for (const row of db.prepare('SELECT id, name FROM projects').all()) {
          if (typeof row.id === 'string' && typeof row.name === 'string') projects.set(row.id, { id: row.id, name: row.name, roots: [] })
        }
        if (hasProjects && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_roots'").get()) {
          for (const row of db.prepare('SELECT project_id, path FROM project_roots').all()) {
            const root = folder(row.path)
            if (root && typeof row.project_id === 'string') projects.get(row.project_id)?.roots.push(root)
          }
        }
        break
      } finally { db.close() }
    } catch { /* An older readable state database can still provide metadata */ }
  }
  return { threads, projects }
}

export function createChatMetadata(home: string) {
  const index = readWhenChanged(titles)
  const desktop = readWhenChanged(desktopProjects)
  return async (chats: Chat[]) => {
    if (!chats.length) return chats
    const [names, local, rows] = await Promise.all([
      index(join(home, 'session_index.jsonl')),
      desktop(join(home, '.codex-global-state.json')),
      stateRows(home, chats.flatMap(chat => [chat.id, ...chat.agents?.map(agent => agent.id) ?? []])),
    ])
    const projects = [...rows.projects.values(), ...local?.projects.values() ?? []]
    return chats.map(original => {
      const chat = original.agents ? { ...original, agents: original.agents.map(agent => {
        const name = string(rows.threads.get(agent.id)?.name) ?? names?.get(agent.id)
        return name ? { ...agent, name } : agent
      }) } : original
      const row = rows.threads.get(chat.id)
      const title = string(row?.name) ?? names?.get(chat.id) ?? string(row?.title) ?? chat.title ?? string(row?.preview)?.slice(0, 100)
      const projectId = string(row?.project_id) ?? string(object(local?.assignments[chat.id]).projectId)
      const projectName = projectId && (rows.projects.get(projectId)?.name ?? local?.projects.get(projectId)?.name)
      if (projectId && projectName) return { ...chat, title, project: projectName, projectKey: `project:${projectId}` }
      if (local?.projectless.has(chat.id)) return { ...chat, title, project: 'Projectless', projectKey: null }

      const cwd = folder(chat.cwd)
      const roots = [cwd, ...(local?.hints.map(hint => folder(hint[chat.id])) ?? [])].filter(Boolean) as string[]
      let match: { project: Project, length: number } | undefined
      for (const project of projects) {
        for (const root of project.roots) {
          if (root.length > (match?.length ?? 0) && roots.some(path => path === root || path.startsWith(root + '/'))) match = { project, length: root.length }
        }
      }
      if (match) return { ...chat, title, project: match.project.name, projectKey: `project:${match.project.id}` }
      if (!cwd || chat.client === 'Desktop' && local?.projects.size) return { ...chat, title, project: 'Projectless', projectKey: null }
      return { ...chat, title, project: basename(chat.cwd!.replaceAll('\\', '/')), projectKey: `folder:${cwd}` }
    })
  }
}
