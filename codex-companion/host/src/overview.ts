import { groupStatus, isRunning, needsAttention } from './display.ts'
import type { Preferences } from './preferences.ts'
import { chatStatus, type Chat, type ChatStatus } from './sessions.ts'

const rotationMs = 8000
type Attention = ReadonlyMap<string, 'Approval' | 'Question'>

export function observedStatus(chat: Chat, now: number, attention: Attention): ChatStatus {
  const request = attention.get(chat.id)
  if (request) return request
  if (chat.steeredAt && now - chat.steeredAt < 3000 && (chat.status === 'Working' || chat.status === 'Tool')) return 'Steered'
  return chat.status
}

export function createChatFollower() {
  let nextRotation = 0
  let pinnedUntil = 0
  let previous: string | undefined
  let lastStatus: ChatStatus | undefined
  let finishedUntil = 0

  function pin(now: number) {
    pinnedUntil = now + rotationMs
  }

  function update(chats: readonly Chat[], selected: string | undefined, now: number, mode: Preferences['follow'], live: Attention, passive: boolean) {
    const current = chats.find(chat => chat.id === selected)
    const status = current && groupStatus(current, now)
    if (previous !== selected || !passive) {
      nextRotation = now + rotationMs
      finishedUntil = 0
    } else if (lastStatus && isRunning(lastStatus) && (status === 'Ended' || status === 'Error' || status === 'Stopped')) {
      finishedUntil = now + 1800
    }
    previous = selected
    lastStatus = status
    if (!passive || mode === 'Manual') return current ?? chats[0]
    // Keep an actionable request visible until it resolves, even if a newer one arrives
    const actionable = chats.filter(chat => live.has(chat.id))
    const waiting = actionable.length ? actionable : chats.filter(chat => needsAttention(groupStatus(chat, now)))
    if (waiting.length) {
      nextRotation = now + rotationMs
      return current && waiting.includes(current) ? current : waiting[0]
    }
    if (mode === 'Waiting only' || current && now < Math.max(pinnedUntil, finishedUntil)) return current ?? chats[0]
    const running = chats.filter(chat => isRunning(groupStatus(chat, now)))
    if (!running.length) return current ?? chats[0]
    const steered = running.find(chat => chat.status === 'Steered')
    if (steered) return steered
    if (!current || !running.includes(current)) return running[0]
    if (now < nextRotation) return current
    nextRotation = now + rotationMs
    // Stable ordering prevents a busy pair from starving a third chat on every scan
    running.sort((a, b) => a.id.localeCompare(b.id))
    return running[(running.indexOf(current) + 1) % running.length]
  }

  return { pin, update }
}

type Playback = {
  turnId?: string
  lastCall?: string
  current?: string
  releaseAt: number
  queue: string[]
  since: number
}

export function createToolPlayback() {
  const turns = new Map<string, Playback>()
  let displayed: Playback | undefined

  function enqueue(state: Playback, name: string) {
    if (name === 'Code Mode' || (state.queue.at(-1) ?? state.current) === name) return
    state.queue.push(name)
  }

  function collect(chat: Chat, now: number, live?: string, started: readonly string[] = []) {
    const status = chatStatus(chat, now)
    if (!isRunning(status) && !needsAttention(status) && !live) {
      turns.delete(chat.id)
      return
    }
    let state = turns.get(chat.id)
    if (!state || state.turnId !== chat.turnId) {
      // Ignore old history on initial attachment, never age out a call once playback has started
      state = { turnId: chat.turnId, queue: [], releaseAt: 0, since: now - 2500 }
      turns.set(chat.id, state)
    }
    for (const name of started) enqueue(state, name)
    const calls = chat.recentTools ?? []
    const start = state.lastCall ? calls.findIndex(call => call.id === state.lastCall) + 1 : 0
    for (const call of calls.slice(start)) {
      if (call.at < state.since) continue
      for (const name of call.name.split(' / ')) {
        if (name === 'Terminal' && (started.length || live && live !== 'Code Mode')) continue
        enqueue(state, name)
      }
    }
    state.lastCall = calls.at(-1)?.id
    return state
  }

  function observe(chats: readonly Chat[], selected: string | undefined, now: number) {
    for (const id of turns.keys()) if (!chats.some(chat => chat.id === id)) turns.delete(id)
    for (const chat of chats) if (chat.id !== selected) collect(chat, now)
  }

  function update(chat: Chat | undefined, live: string | undefined, now: number, visible: boolean, started: readonly string[] = []) {
    const state = chat && collect(chat, now, live, started)
    const active = chat && visible && !needsAttention(groupStatus(chat, now)) && chat.status !== 'Steered'
    if (displayed && (!active || displayed !== state) && displayed.current) {
      if (now < displayed.releaseAt) displayed.queue.unshift(displayed.current)
      displayed.current = undefined
      displayed.releaseAt = 0
    }
    displayed = active ? state : undefined
    if (!state || !active) return
    if (now >= state.releaseAt) {
      const name = live && live !== 'Code Mode' ? live : chat.step?.split(' / ').at(-1)
      const next = state.queue.shift() ?? name
      if (next !== state.current) {
        state.current = next
        state.releaseAt = next ? now + 1500 : 0
      }
    }
    return state.current
  }

  function settling(until: number) {
    if (displayed?.current) displayed.releaseAt = Math.max(displayed.releaseAt, until + 1200)
  }
  return { observe, update, settling }
}
