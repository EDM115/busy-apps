import type { LiveSettings } from './app-server.ts'
import type { ControlPanel } from './control.ts'
import { motionFor, motionX } from './motion.ts'
import { defaultPreferences, pageMenu, type ControlMode, type Preferences } from './preferences.ts'
import { chatStatus, type Chat, type ChatStatus } from './sessions.ts'
import type { QuotaSample, QuotaWindow } from './usage.ts'

export const pages = ['Overview', 'Usage', 'Context', 'Chats', 'Agents', 'Settings'] as const
export type Page = typeof pages[number]
type Screen = 'front' | 'back'
type TextStyle = 'tiny' | 'small' | 'normal' | 'bold'
type MeterReading = 'remaining' | 'used'
export type MeterAppearance = { value: number, color: string }
type AnimateMeter = (id: string, identity: string, target: MeterAppearance | undefined, emptyColor: string) => MeterAppearance | undefined
type BaseElement = { id: string, display: Screen, x: number, y: number, align: 'top_left' | 'top_right', z_index: number, timeout: number }
export type Element = BaseElement & ({ type: 'text', text: string, color: string, font: TextStyle, width: number, scroll_rate?: number, scroll_start_delay?: number, scroll_repeat_delay?: number } | { type: 'rectangle', width: number, height: number, fill: 'solid', fill_colors: string[], border_width: number } | { type: 'animation', path: string, loop: boolean, section?: string, await_previous_end?: boolean } | { type: 'xpmbitmap', data: string })

const white = '#FFFFFFFF'
const gray = '#A0A0A0FF'
const dim = '#343434FF'
const black = '#000000FF'
const accent = '#8FADFFFF'
export const statusColors: Record<ChatStatus, string> = {
  Idle: gray, Working: accent, Tool: accent, Question: '#FFC261FF', Approval: '#FF6262FF',
  Ended: '#69DC9FFF', Stopped: '#FFC261FF', Error: '#FF6262FF', Stale: gray,
}
const timeout = 10
const animationTimeout = 60
const marquee = { scroll_rate: 1080, scroll_start_delay: 750, scroll_repeat_delay: 1000 }
const compactTokens = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 0 })
const resetClock = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

// The animation’s idle frame with a palette that fits the firmware XPM limit
const stillCodex = `! XPM2
16 16 26 1
. c None
a c #020204
b c #0E1018
c c #111526
d c #2B3062
e c #44466F
f c #2C33A5
g c #3744AB
h c #4F598F
i c #5A64AB
j c #333AD0
k c #363BFD
l c #3C44F9
m c #4756FE
n c #5971F5
o c #6A7BF9
p c #4E5ED7
q c #6988FC
r c #7696FC
s c #728DF8
t c #7DA4FF
u c #6F86DC
v c #9092FB
w c #AFA6FD
x c #9CA0F9
y c #837FC3
....aeiiea......
.aabywwwwihhd...
a..iwxwwwwwwwiaa
.bhvxxwwwxxxvve.
cuvvxxxxxxvvvop.
irruevvvvvvvoop.
orrs.evsrssqoopb
nrrviaurrssqqoog
hsqri.utttttrqqp
bpooadrqihhhsrqn
.gnpdnonccccussg
.jmmmmmnnooqqqnc
.dlkkllmmmmmnic.
aajlkkkklllmg..a
..adjjjkkkllcaa.
......bfjjfb.a..`

function displayText(value: string) {
  return value.normalize('NFKD').replace(/\p{Mark}/gu, '').replace(/[^\x20-\x7e·]/g, '?').trim() || '-'
}

function text(id: string, display: Screen, x: number, y: number, value: string, width: number, font: TextStyle = 'small', color = white, align: BaseElement['align'] = 'top_left'): Extract<Element, { type: 'text' }> {
  return { id, display, x, y, type: 'text', text: displayText(value), width, font, align, color, z_index: 3, timeout }
}

function rect(id: string, display: Screen, x: number, y: number, width: number, height: number, color: string, z_index = 2): Element {
  return { id, display, x, y, type: 'rectangle', width, height, align: 'top_left', fill: 'solid', fill_colors: [color], border_width: 0, z_index, timeout }
}

function meterColor(value: number, reading: MeterReading) {
  const headroom = reading === 'used' ? 100 - value : value
  return headroom <= 10 ? '#FF6262FF' : headroom <= 30 ? '#FFC261FF' : '#69DC9FFF'
}

function meter(elements: Element[], id: string, display: Screen, x: number, y: number, width: number, value: number, verticalHeight?: number, color = white) {
  elements.push(rect(`${id}.track`, display, x, y, width, verticalHeight ?? 2, dim))
  const fill = Math.round((verticalHeight ?? width) * Math.max(0, Math.min(100, value)) / 100)
  if (!fill) return
  if (verticalHeight) elements.push(rect(`${id}.value`, display, x, y + verticalHeight - fill, width, fill, color, 3))
  else elements.push(rect(`${id}.value`, display, x, y, fill, 2, color, 3))
}

function age(at: number, now: number): string {
  if (!at) return 'Waiting for an event'
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`
}

function resetTime(row: QuotaWindow): string | undefined {
  if (row.resetsAt) return resetClock.format(row.resetsAt * 1000)
}

function resetCountdown(row: QuotaWindow, now: number): string | undefined {
  if (!row.resetsAt) return
  const minutes = Math.ceil((row.resetsAt * 1000 - now) / 60_000)
  if (minutes <= 0) return 'Reset due'
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return `In ${Math.floor(hours / 24)}d ${hours % 24}h`
  return hours ? `In ${hours}h ${minutes % 60}m` : `In ${minutes}m`
}

function quotaLabel(row: QuotaWindow) {
  return row.label.replace(/\b5 hour$/, '5h')
}

function contextUse(chat: Chat | undefined) {
  if (chat?.context) return Math.round(100 * Math.min(1, chat.context.used / chat.context.capacity))
}

export function isRunning(status: ChatStatus) {
  return status === 'Working' || status === 'Tool'
}

export function needsAttention(status: ChatStatus) {
  return status === 'Question' || status === 'Approval'
}

export function groupStatus(chat: Chat, now: number): ChatStatus {
  const own = chatStatus(chat, now)
  if (needsAttention(own)) return own
  const agents = chat.agents?.map(agent => chatStatus(agent, now)) ?? []
  return agents.find(needsAttention) ?? (isRunning(own) ? own : agents.find(isRunning) ?? own)
}

export type Dashboard = {
  page: Page
  focus?: boolean
  selected?: Chat
  chatCandidateId?: string
  chats: readonly Chat[]
  quota?: QuotaSample
  quotaOffset: number
  logo?: { path: string, width: number, height: number, still: boolean }
  motion?: string
  preferences?: Preferences
  menuIndex?: number
  agentIndex?: number
  testCue?: string
  controlsOnline?: boolean
  controlMode?: ControlMode
  control?: ControlPanel
  liveSettings?: LiveSettings
  liveRequests?: number
  liveAttention?: 'Approval' | 'Question'
  liveTool?: string
  now: number
}

export function render(view: Dashboard, animateMeter?: AnimateMeter): Element[] {
  const { page, selected: chat, quota, now } = view
  const preferences = view.preferences ?? defaultPreferences
  const observed = chat ? chatStatus(chat, now) : 'Idle'
  const status = view.liveAttention ?? (view.liveTool && !needsAttention(observed) ? 'Tool' : observed)
  const used = contextUse(chat)
  const windows = quota?.rows ?? []
  const selectedWindow = windows[view.quotaOffset] ?? windows[0]
  const elements = [rect('front.bg', 'front', 0, 0, 72, 16, black, 0), rect('back.bg', 'back', 0, 0, 160, 80, black, 0)]
  const respond = needsAttention(status)
  const normalPage = !view.control && view.menuIndex === undefined && !respond
  // Firmware restarts marquees and players when their elements are resent
  function label(...args: Parameters<typeof text>) {
    const element = text(...args)
    elements.push(preferences.scroll ? { ...element, ...marquee, timeout: normalPage ? animationTimeout : timeout } : element)
  }
  const active = isRunning(status)
  const animatedTimeout = normalPage ? animationTimeout : timeout
  const motion = !view.control && preferences.motion && view.motion && motionFor(status, chat?.tier)
  if (motion && view.motion) {
    elements.push({ id: 'front.motion', display: 'front', x: motionX, y: 0, align: 'top_left', type: 'animation', path: view.motion, section: motion, loop: true, timeout: animatedTimeout, z_index: 1 })
  }
  const logo = view.logo
  if (logo && (active || logo.still)) {
    elements.push({
      // The firmware pauses a completed section's player, so resuming needs a fresh widget
      id: active ? 'front.logo' : 'front.logo.idle', display: 'front', x: Math.floor((16 - logo.width) / 2), y: Math.floor((16 - logo.height) / 2),
      type: 'animation', path: logo.path, loop: active, section: active ? undefined : 'idle', await_previous_end: active,
      align: 'top_left', z_index: 3, timeout: animatedTimeout,
    })
  } else {
    elements.push({ id: 'front.logo.still', display: 'front', x: 0, y: 0, align: 'top_left', type: 'xpmbitmap', data: stillCodex, timeout, z_index: 3 })
  }
  function front(title: string, detail: string, value?: string, color = white, width = 53) {
    const narrow = width < 53
    const valueWidth = narrow ? 15 : 20
    label('front.title', 'front', 18, 1, title, value ? Math.min(32, width - valueWidth - 1) : width, 'small', color)
    if (value) label('front.value', 'front', 18 + width, 1, value, valueWidth, narrow || page === 'Settings' ? 'tiny' : 'small', white, 'top_right')
    label('front.detail', 'front', 18, 8, detail, width, detail.includes('·') ? 'small' : 'tiny')
  }
  function frontMeter(id: string, x: number, identity: string, value: number | undefined, reading: MeterReading = 'remaining'): boolean {
    const target = value === undefined ? undefined : { value, color: meterColor(value, reading) }
    const appearance = animateMeter ? animateMeter(id, identity, target, meterColor(0, reading)) : target
    if (!appearance) return false
    meter(elements, id, 'front', x, 1, 3, appearance.value, 14, appearance.color)
    return true
  }

  const menuOpen = view.menuIndex !== undefined
  label('back.title', 'back', 4, 3, view.control?.title ?? (menuOpen ? `${page} menu` : page === 'Overview' ? 'Codex' : page), 110, 'bold')
  elements.push(rect('back.rule', 'back', 4, 17, 142, 1, dim))
  function line(index: number, value: string, color = white) {
    label(`back.line.${index}`, 'back', 4, 22 + index * 10, value, 142, 'small', color)
  }
  if (view.control) {
    front(view.control.frontTitle ?? view.control.title, view.control.front)
    view.control.lines.slice(0, 4).forEach((value, row) => { if (value) line(row, value) })
    line(4, view.control.footer, gray)
    if (view.control.holdProgress !== undefined) {
      const progress = view.control.holdProgress
      for (const [screen, x, y, width, height] of [['front', 18, 15, 53, 1], ['back', 4, 76, 142, 2]] as const) {
        elements.push(rect(`${screen}.hold.track`, screen, x, y, width, height, dim))
        const fill = Math.floor(width * progress)
        const color = screen === 'back' ? white : progress === 1 ? statusColors.Ended : accent
        if (fill) elements.push(rect(`${screen}.hold.fill`, screen, x, y, fill, height, color, 3))
      }
    }
    return elements
  }
  if (view.menuIndex !== undefined) {
    const items = pageMenu(page, preferences, view.testCue, view.controlMode)
    const index = Math.min(view.menuIndex, items.length - 1)
    const selected = items[index]
    const start = Math.floor(index / 4) * 4
    front(selected.label, selected.value ?? 'Start: select')
    items.slice(start, start + 4).forEach(({ label: name, value }, row) => {
      const active = row + start === index
      line(row, `${active ? '> ' : ''}${name}${value ? ` / ${value}` : ''}`, active ? white : gray)
    })
    line(4, 'Start: select / Back: exit', gray)
    return elements
  }
  const statuses = view.chats.map(item => {
    const grouped = groupStatus(item, now)
    if (item.id !== chat?.id) return grouped
    return view.liveAttention ?? (view.liveTool && !needsAttention(grouped) ? 'Tool' : grouped)
  })
  const running = statuses.filter(isRunning).length
  const waiting = statuses.filter(needsAttention).length
  if ((page === 'Overview' || page === 'Chats') && (running || waiting)) {
    label('back.chat-counts', 'back', 146, 6, `${running} run / ${waiting} wait`, 75, 'tiny', gray, 'top_right')
  }
  switch (page) {
    case 'Overview': {
      const model = [chat?.model?.replace(/^gpt-/i, ''), chat?.effort].filter(Boolean).join('·')
      const tool = view.liveTool ?? chat?.step
      const usage = windows.slice(0, 2).map(row => `${quotaLabel(row)} ${Math.floor(row.remaining)}%`)
      if (windows.length < 2 && used !== undefined) usage.push(`Ctx ${used}%`)
      const activity = active ? tool || model || 'Turn in progress' : chat ? age(chat.activityAt, now) : 'No local chats'
      const requestHint = view.liveRequests ? 'Start: requests' : 'Open Codex'
      const detail = respond ? requestHint : preferences.overview === 'Model' ? model || 'No model' : preferences.overview === 'Usage' ? usage.join(' / ') || 'No quota yet' : activity
      const first = windows[0] && frontMeter('front.first', 62, `quota:${windows[0].id}`, windows[0].remaining)
      const second = windows[1] ? frontMeter('front.second', 67, `quota:${windows[1].id}`, windows[1].remaining)
        : chat && frontMeter('front.second', 67, `context:${chat.id}`, used, 'used')
      front(status, detail.replaceAll(' / ', '·'), undefined, statusColors[status], first || second ? 44 : 53)
      line(0, chat ? chat.project : 'No local chats yet')
      if (chat) {
        line(1, tool && status !== 'Stale' ? `${status} / ${tool}` : status)
        if (chat.model) line(2, [chat.model, chat.effort].filter(Boolean).join(' / '), gray)
        const agents = chat.agents ?? []
        line(3, agents.length ? `Agents ${agents.filter(agent => isRunning(chatStatus(agent, now))).length}/${agents.length}` : `Activity ${age(chat.activityAt, now).toLowerCase()}`, gray)
      }
      if (respond) line(4, view.liveRequests ? 'Start: requests' : 'Respond in Codex', gray)
      else line(4, view.controlsOnline === false ? 'Reconnecting controls' : 'Wheel: pages', gray)
      break
    }
    case 'Usage': {
      if (!selectedWindow) {
        front(page, 'No quota yet')
        line(0, 'Waiting for Codex quota')
        line(2, 'Start: quota menu', gray)
        break
      }
      const reset = (preferences.reset === 'Time left' ? resetCountdown(selectedWindow, now) : resetTime(selectedWindow)) ?? 'No reset time'
      front(quotaLabel(selectedWindow), view.focus ? `> ${reset}` : reset, `${Math.floor(selectedWindow.remaining)}%`, white, 48)
      frontMeter('front.meter', 67, `quota:${selectedWindow.id}`, selectedWindow.remaining)
      const start = Math.floor(Math.max(0, windows.indexOf(selectedWindow)) / 2) * 2
      windows.slice(start, start + 2).forEach((row, index) => {
        const y = 22 + index * 24
        label(`quota.${index}.label`, 'back', 4, y, row.label, 110)
        label(`quota.${index}.percent`, 'back', 146, y, `${Math.floor(row.remaining)}%`, 30, 'small', white, 'top_right')
        meter(elements, `quota.${index}`, 'back', 4, y + 9, 142, row.remaining)
        const time = resetTime(row)
        label(`quota.${index}.reset`, 'back', 4, y + 13, time ? `Reset ${time}` : 'Reset time unavailable', 142, 'tiny', gray)
      })
      const stale = now - (quota?.at ?? 0) > 5 * 60_000
      label('back.footer', 'back', 4, 71, stale ? `Last seen ${age(quota?.at ?? 0, now)}` : windows.length > 1 ? view.focus ? 'Wheel: quota / Start: done' : 'OK: choose quota' : 'Start: quota menu', 142, 'tiny', gray)
      break
    }
    case 'Context': {
      line(0, chat?.project ?? 'Select a chat')
      const hasMeter = chat && frontMeter('front.meter', 67, `context:${chat.id}`, used, 'used')
      if (used === undefined || !chat?.context) {
        front(page, 'No sample yet', undefined, white, hasMeter ? 48 : 53)
        line(1, 'No context sample yet', gray)
      } else {
        const format = preferences.counts === 'Exact' ? (value: number) => value.toLocaleString('en-US') : compactTokens.format
        front(page, `${format(chat.context.used)} / ${format(chat.context.capacity)}`, `${used}%`, white, 48)
        line(1, `${used}% used  /  ${chat.context.used.toLocaleString('en-US')} of ${chat.context.capacity.toLocaleString('en-US')}`)
        meter(elements, 'back.context', 'back', 4, 44, 142, used)
        line(3, `Last sample ${age(chat.context.at, now).toLowerCase()}`, gray)
      }
      break
    }
    case 'Chats': {
      const target = view.chats.find(item => item.id === view.chatCandidateId) ?? chat
      const index = view.chats.findIndex(item => item.id === target?.id)
      front(page, target ? `${view.focus ? '> ' : ''}${target.project}` : 'No local chats', index >= 0 ? `${index + 1}/${view.chats.length}` : undefined)
      const start = Math.floor(Math.max(0, index) / 4) * 4
      view.chats.slice(start, start + 4).forEach((item, row) => line(row, `${item.id === target?.id ? '>' : ' '} ${item.project} / ${statuses[start + row]}`, item.id === target?.id ? white : gray))
      if (!view.chats.length) line(0, 'No local chats yet')
      line(4, view.focus ? 'Wheel: choose / Start: done' : 'OK: choose chat', gray)
      break
    }
    case 'Agents': {
      const agents = chat?.agents ?? []
      const index = Math.min(Math.max(0, view.agentIndex ?? 0), Math.max(agents.length - 1, 0))
      const agent = agents[index]
      const inProgress = agents.filter(item => { const status = chatStatus(item, now); return isRunning(status) || needsAttention(status) }).length
      front(page, agent ? `${view.focus ? '> ' : ''}${agent.name}` : 'No agents seen', `${inProgress}/${agents.length}`)
      const start = Math.floor(index / 4) * 4
      agents.slice(start, start + 4).forEach((item, row) => {
        const selected = row + start === index
        const status = chatStatus(item, now)
        line(row, `${selected ? '> ' : ''}${item.name} / ${status}${item.step && isRunning(status) ? ` / ${item.step}` : ''}`, selected ? white : gray)
      })
      if (!agent) line(0, chat ? 'No delegated agents observed' : 'Select a chat first', gray)
      line(4, view.focus ? 'Wheel: browse / Start: done' : `${inProgress} active / ${agents.length} observed`, gray)
      break
    }
    case 'Settings': {
      const model = view.liveSettings?.model ?? chat?.model
      const effort = view.liveSettings ? view.liveSettings.effort : chat?.effort
      const tier = view.liveSettings ? view.liveSettings.serviceTier ?? 'default' : chat?.tier
      front(page, model ?? 'No model', effort)
      line(0, model ?? 'Model unavailable')
      line(1, `Effort ${effort ?? '-'}  Tier ${tier ?? '-'}`, gray)
      line(2, `Approval ${chat?.approval ?? '-'}  ${chat?.reviewer ?? '-'}`, gray)
      line(3, `Permissions ${chat?.permissions ?? '-'}`, gray)
      line(4, `Mode ${chat?.mode ?? '-'}`, gray)
      break
    }
  }
  return elements
}
