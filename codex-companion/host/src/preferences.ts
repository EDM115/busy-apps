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
  motion: [false, true],
  scroll: [false, true],
  statusEffect: ['Scramble', 'Color sweep', 'Soft settle', 'Pixel reveal'],
  statusPill: ['Off', 'Flowing sheen', 'Soft glow', 'Traveling rim'],
  endedSweep: [false, true],
  sound: [false, true],
  lights: [false, true],
} as const

export type PreferenceKey = keyof typeof options
export type Preferences = { [K in PreferenceKey]: (typeof options)[K][number] }
export const defaultPreferences: Preferences = {
  overview: 'Activity', reset: 'Local time', counts: 'Compact', order: 'Recent',
  motion: true, scroll: true, statusEffect: 'Scramble', statusPill: 'Off', endedSweep: false, sound: true, lights: true,
}

export function isPreference(key: string): key is PreferenceKey {
  return Object.hasOwn(options, key)
}

function preferenceLabel(value: string | boolean) {
  return typeof value === 'boolean' ? value ? 'On' : 'Off' : value
}

export function preferenceChoices(prefs: Preferences, key: PreferenceKey) {
  return options[key].map(value => ({ label: preferenceLabel(value), selected: prefs[key] === value, preferences: { ...prefs, [key]: value } }))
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
  Settings: ['model', 'effort', 'serviceTier', 'sound', 'lights', 'scroll', 'statusEffect', 'statusPill', 'endedSweep', 'motion', 'chooseCue', 'playCue'],
} as const satisfies Record<Page, readonly MenuAction[]>

type MenuAction = PreferenceKey | 'chooseQuota' | 'refreshQuota' | 'chooseChat' | 'chooseAgent' | 'nextWaiting' | 'chooseCue' | 'playCue' | 'requests' | 'interrupt' | 'model' | 'effort' | 'serviceTier'
const labels: Record<MenuAction, string> = {
  overview: 'Home detail', reset: 'Reset display', counts: 'Token counts', order: 'Chat order',
  motion: 'Background', scroll: 'Text scroll', statusEffect: 'Status effect', statusPill: 'Status pill', endedSweep: 'Ended sweep', sound: 'Sounds', lights: 'Status lights',
  chooseQuota: 'Choose quota', refreshQuota: 'Refresh quota', chooseChat: 'Choose chat', chooseCue: 'Test cue', playCue: 'Play cue',
  chooseAgent: 'Choose agent', nextWaiting: 'Next waiting', requests: 'Requests', interrupt: 'Stop turn',
  model: 'Codex model', effort: 'Thinking level', serviceTier: 'Speed tier',
}

export type ControlMode = 'none' | 'desktop' | 'shared'

export function pageMenu(page: Page, preferences: Preferences, cue: string = 'Question', controlMode: ControlMode = 'none') {
  return menuKeys[page].map(action => {
    const current = isPreference(action) ? preferences[action] : action === 'chooseCue' ? cue : undefined
    const value = current === undefined ? undefined : preferenceLabel(current)
    return { action, label: labels[action], value }
  }).filter(({ action }) => {
    if (action === 'requests') return controlMode !== 'none'
    if (['interrupt', 'model', 'effort', 'serviceTier'].includes(action)) return controlMode === 'shared'
    return true
  })
}
