import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Page } from './display.ts'
import { object } from './usage.ts'

const options = {
  overview: ['Activity', 'Model', 'Usage', 'Context', 'Agents', 'Chat'],
  startAction: ['Cycle details', 'Open menu'],
  menuStyle: ['Native', 'Classic'],
  reset: ['Local time', 'Time left'],
  counts: ['Compact', 'Exact'],
  order: ['Recent', 'Name'],
  motion: [false, true],
  scroll: [false, true],
  statusEffect: ['Scramble', 'Color sweep', 'Soft settle', 'Pixel reveal', 'Instant'],
  statusPill: ['Off', 'By status', 'Waves', 'Edge lights', 'Code lines', 'Flowing sheen', 'Soft glow', 'Traveling rim'],
  motionMix: ['Balanced', 'All layers'],
  endedSweep: [false, true],
  sound: [false, true],
  lights: [false, true],
} as const

export type PreferenceKey = keyof typeof options
export type Preferences = { [K in PreferenceKey]: (typeof options)[K][number] }
export const defaultPreferences: Preferences = {
  overview: 'Activity', reset: 'Local time', counts: 'Compact', order: 'Recent',
  startAction: 'Cycle details', menuStyle: 'Native', motionMix: 'Balanced',
  motion: true, scroll: true, statusEffect: 'Scramble', statusPill: 'By status', endedSweep: false, sound: true, lights: true,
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

export function nextOverviewDetail(detail: Preferences['overview']) {
  const choices = options.overview
  return choices[(choices.indexOf(detail) + 1) % choices.length]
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
  Settings: ['model', 'effort', 'serviceTier', 'menuStyle', 'startAction', 'scroll', 'statusEffect', 'statusPill', 'endedSweep', 'motion', 'motionMix', 'sound', 'lights', 'chooseCue', 'playCue'],
} as const satisfies Record<Page, readonly MenuAction[]>

type MenuAction = PreferenceKey | 'chooseQuota' | 'refreshQuota' | 'chooseChat' | 'chooseAgent' | 'nextWaiting' | 'chooseCue' | 'playCue' | 'requests' | 'interrupt' | 'model' | 'effort' | 'serviceTier'
const labels: Record<MenuAction, string> = {
  overview: 'Home detail', reset: 'Reset display', counts: 'Token counts', order: 'Chat order',
  menuStyle: 'Menu style', startAction: 'Overview Start', motionMix: 'Motion mix',
  motion: 'Background', scroll: 'Text scroll', statusEffect: 'Status effect', statusPill: 'Status pill', endedSweep: 'Ended sweep', sound: 'Sounds', lights: 'Status lights',
  chooseQuota: 'Choose quota', refreshQuota: 'Refresh quota', chooseChat: 'Choose chat', chooseCue: 'Test cue', playCue: 'Play cue',
  chooseAgent: 'Choose agent', nextWaiting: 'Next waiting', requests: 'Requests', interrupt: 'Stop turn',
  model: 'Codex model', effort: 'Thinking level', serviceTier: 'Speed tier',
}

const frontLabels: Partial<Record<MenuAction, string>> = {
  overview: 'Detail', startAction: 'Start', menuStyle: 'Menu', counts: 'Counts', reset: 'Reset', order: 'Order',
  statusPill: 'Pill', statusEffect: 'Effect', endedSweep: 'Sweep', motionMix: 'Mix', motion: 'Backdrop',
  chooseChat: 'Chat', chooseAgent: 'Agent', chooseQuota: 'Quota', model: 'Model', effort: 'Effort', serviceTier: 'Speed',
}

export type ControlMode = 'none' | 'desktop' | 'shared'

export function pageMenu(page: Page, preferences: Preferences, cue: string = 'Question', controlMode: ControlMode = 'none') {
  return menuKeys[page].map(action => {
    const current = isPreference(action) ? preferences[action] : action === 'chooseCue' ? cue : undefined
    const value = current === undefined ? undefined : preferenceLabel(current)
    return { action, label: labels[action], frontLabel: frontLabels[action] ?? labels[action], value }
  }).filter(({ action }) => {
    if (action === 'requests') return controlMode !== 'none'
    if (['interrupt', 'model', 'effort', 'serviceTier'].includes(action)) return controlMode === 'shared'
    return true
  })
}
