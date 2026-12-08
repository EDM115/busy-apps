import { moveSelection } from './control.ts'
import type { Chat } from './sessions.ts'

type Choice = { id: string, label: string, count?: number, chat?: Chat }
type Level = { kind: 'scope' | 'projects' | 'chats', selected?: string, project?: string | null }
export type ChatPicker = { key: string, title: string, rows: Choice[], index: number }

export function chatLabel(chat: Chat) {
  return chat.title ?? (chat.projectKey === null ? 'Untitled chat' : chat.project)
}

function projectKey(chat: Chat) {
  return chat.projectKey === undefined ? chat.project : chat.projectKey
}

export function createChatPicker() {
  const levels: Level[] = []

  function reset() { levels.length = 0 }

  function begin(chats: readonly Chat[], selected?: Chat) {
    reset()
    if (!chats.length) return false
    levels.push({ kind: 'scope', selected: selected && projectKey(selected) === null ? 'projectless' : 'projects' })
    return true
  }

  function view(chats: readonly Chat[]): ChatPicker | undefined {
    const level = levels.at(-1)
    if (!level) return
    let rows: Choice[]
    let title: string
    if (level.kind === 'scope') {
      const count = chats.filter(chat => projectKey(chat) !== null).length
      title = 'Choose a group'
      rows = [
        { id: 'projects', label: 'Projects', count },
        { id: 'projectless', label: 'Projectless', count: chats.length - count },
      ].filter(row => row.count > 0)
    } else if (level.kind === 'projects') {
      const projects = new Map<string, Choice>()
      for (const chat of chats) {
        const id = projectKey(chat)
        if (id === null) continue
        const group = projects.get(id)
        if (group) group.count = (group.count ?? 0) + 1
        else projects.set(id, { id, label: chat.project, count: 1 })
      }
      title = 'Choose project'
      rows = [...projects.values()].sort((a, b) => a.label.localeCompare(b.label, 'en') || a.id.localeCompare(b.id))
      const labels = new Map<string, number>()
      for (const row of rows) labels.set(row.label, (labels.get(row.label) ?? 0) + 1)
      const seen = new Map<string, number>()
      for (const row of rows) if ((labels.get(row.label) ?? 0) > 1) {
        const count = (seen.get(row.label) ?? 0) + 1
        seen.set(row.label, count)
        const parent = /^folder:.*\/([^/]+)\/[^/]+$/.exec(row.id)?.[1]
        row.label += parent ? ` (${parent})` : ` (${count})`
      }
    } else {
      const matching = chats.filter(chat => projectKey(chat) === level.project)
      title = level.project === null ? 'Projectless' : matching[0]?.project ?? 'Choose chat'
      rows = matching.map(chat => ({ id: chat.id, label: chatLabel(chat), chat }))
    }
    return { key: `picker:Chats:${level.kind}:${level.project ?? ''}`, title, rows, index: Math.max(0, rows.findIndex(row => row.id === level.selected)) }
  }

  function move(chats: readonly Chat[], delta: number) {
    const level = levels.at(-1)
    const picker = view(chats)
    const target = picker?.rows[moveSelection(picker.index, delta, picker.rows.length)]
    if (level && target) level.selected = target.id
  }

  function choose(chats: readonly Chat[], selected?: Chat): string | undefined {
    const level = levels.at(-1)
    const picker = view(chats)
    const choice = picker?.rows[picker.index]
    if (!level || !choice) return
    level.selected = choice.id
    const project = selected && projectKey(selected)
    if (level.kind === 'scope' && choice.id === 'projects') levels.push({ kind: 'projects', selected: project ?? undefined })
    else if (level.kind === 'scope') levels.push({ kind: 'chats', project: null, selected: project === null ? selected?.id : undefined })
    else if (level.kind === 'projects') levels.push({ kind: 'chats', project: choice.id, selected: choice.id === project ? selected?.id : undefined })
    else {
      reset()
      return choice.id
    }
  }

  function back() {
    levels.pop()
    return levels.length > 0
  }

  return { begin, reset, view, move, choose, back }
}
