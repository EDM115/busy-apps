import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Page } from './display.ts'
import { object } from './usage.ts'

const options = {
  overview: ['Activity', 'Model', 'Usage'],
  reset: ['Local time', 'Time left'],
  counts: ['Compact', 'Exact'],
  order: ['Recent', 'Name'],
  motion: [true, false],
  scroll: [true, false],
  sound: [true, false],
  lights: [true, false],
} as const

export type PreferenceKey = keyof typeof options
export type Preferences = { [K in PreferenceKey]: (typeof options)[K][number] }
export const defaultPreferences: Preferences = {
  overview: 'Activity', reset: 'Local time', counts: 'Compact', order: 'Recent',
  motion: true, scroll: true, sound: true, lights: true,
}

export function isPreference(key: string): key is PreferenceKey {
  return Object.hasOwn(options, key)
}

export function nextPreference(prefs: Preferences, key: PreferenceKey): Preferences {
  const choices: readonly (string | boolean)[] = options[key]
  const value = choices[(choices.indexOf(prefs[key]) + 1) % choices.length]
  return { ...prefs, [key]: value }
}

export async function readPreferences(path: string): Promise<Preferences> {
  try {
    const stored = object(JSON.parse(await readFile(path, 'utf8')))
    return { ...defaultPreferences, ...Object.fromEntries(Object.entries(stored).filter(([key, value]) => isPreference(key) && options[key].some(choice => choice === value))) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return { ...defaultPreferences }
  }
}

export async function writePreferences(path: string, preferences: Preferences): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(preferences, null, 2)}\n`, { flag: 'wx' })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

const menuKeys = {
  Overview: ['requests', 'interrupt', 'overview', 'motion'],
  Usage: ['chooseQuota', 'reset', 'refreshQuota'],
  Context: ['counts'],
  Chats: ['chooseChat', 'order', 'nextWaiting'],
  Agents: ['chooseAgent'],
  Settings: ['model', 'effort', 'serviceTier', 'sound', 'lights', 'scroll', 'motion', 'nextCue', 'playCue'],
} as const satisfies Record<Page, readonly MenuAction[]>

type MenuAction = PreferenceKey | 'chooseQuota' | 'refreshQuota' | 'chooseChat' | 'chooseAgent' | 'nextWaiting' | 'nextCue' | 'playCue' | 'requests' | 'interrupt' | 'model' | 'effort' | 'serviceTier'
const labels: Record<MenuAction, string> = {
  overview: 'Home detail', reset: 'Reset display', counts: 'Token counts', order: 'Chat order',
  motion: 'Background', scroll: 'Text scroll', sound: 'Sounds', lights: 'Status lights',
  chooseQuota: 'Choose quota', refreshQuota: 'Refresh quota', chooseChat: 'Choose chat', nextCue: 'Test cue', playCue: 'Play cue',
  chooseAgent: 'Choose agent', nextWaiting: 'Next waiting', requests: 'Requests', interrupt: 'Stop turn',
  model: 'Codex model', effort: 'Thinking level', serviceTier: 'Speed tier',
}

export type ControlMode = 'none' | 'desktop' | 'shared'

export function pageMenu(page: Page, preferences: Preferences, cue: string = 'Question', controlMode: ControlMode = 'none') {
  return menuKeys[page].map(action => {
    const current = isPreference(action) ? preferences[action] : action === 'nextCue' ? cue : undefined
    const value = typeof current === 'boolean' ? current ? 'On' : 'Off' : current
    return { action, label: labels[action], value }
  }).filter(({ action }) => {
    if (action === 'requests') return controlMode !== 'none'
    if (['interrupt', 'model', 'effort', 'serviceTier'].includes(action)) return controlMode === 'shared'
    return true
  })
}
