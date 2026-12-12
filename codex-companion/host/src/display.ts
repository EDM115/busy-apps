import type { LiveSettings } from './app-server.ts'
import { chatLabel, type ChatPicker } from './chat-picker.ts'
import type { ControlPanel } from './control.ts'
import { smallWidth } from './front-subtitle.ts'
import { firstVisibleRow, visibleRows, type ResolveViewport } from './list-viewport.ts'
import { motionFor, motionX } from './motion.ts'
import { planProgress } from './plan.ts'
import { defaultPreferences, displayPreferences, pageMenu, type ControlMode, type Preferences } from './preferences.ts'
import { chatStatus, type Chat, type ChatStatus } from './sessions.ts'
import { pillPlayback, pillWidth, pillX, type StatusCue } from './status-pill.ts'
import type { QuotaSample, QuotaWindow } from './usage.ts'

export const pages = ['Overview', 'Usage', 'Context', 'Chats', 'Agents', 'Plan', 'Settings'] as const
export type Page = typeof pages[number]
const pickerTitles: Partial<Record<Page, string>> = { Usage: 'Quota', Agents: 'Browse', Plan: 'Steps' }
type Screen = 'front' | 'back'
type TextStyle = 'tiny' | 'small' | 'normal' | 'bold'
type MeterReading = 'remaining' | 'used'
export const meterWidth = 3
export const meterHeight = 14
export const meterSteps = meterWidth * meterHeight
export type MeterAppearance = { value: number, color: string, section?: string }
type AnimateMeter = (id: string, identity: string, target: MeterAppearance | undefined, emptyColor: string) => MeterAppearance | undefined
type BaseElement = { id: string, display: Screen, x: number, y: number, align: 'top_left' | 'top_right', z_index: number, timeout: number }
export type Element = BaseElement & ({ type: 'text', text: string, color: string, font: TextStyle, width: number, scroll_rate?: number, scroll_start_delay?: number, scroll_repeat_delay?: number } | { type: 'rectangle', width: number, height: number, fill: 'solid', fill_colors: string[], border_width: number, radius?: number } | { type: 'animation', path: string, loop: boolean, section?: string, await_previous_end?: boolean } | { type: 'xpmbitmap', data: string })

const white = '#FFFFFFFF'
const gray = '#A0A0A0FF'
const dim = '#343434FF'
const black = '#000000FF'
const accent = '#8FADFFFF'
const rowFocus = '#CAD8ECFF'
export const statusColors: Record<ChatStatus, string> = {
  Steered: '#37DFFFFF',
  Idle: gray, Working: accent, Tool: accent, Question: '#FFC261FF', Approval: '#FF6262FF',
  Ended: '#69DC9FFF', Stopped: '#FFC261FF', Error: '#FF6262FF', Stale: gray,
}
const timeout = 10
const animationTimeout = 60
const marquee = { scroll_rate: 1080, scroll_start_delay: 1000, scroll_repeat_delay: 2500 }
const compactTokens = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 0 })
const resetClock = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const activityDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const activityDateWithYear = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })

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

function text(id: string, display: Screen, x: number, y: number, value: string, width: number, font: TextStyle = 'small', color = white, align: BaseElement['align'] = 'top_left', z_index = 3): Extract<Element, { type: 'text' }> {
  return { id, display, x, y, type: 'text', text: displayText(value), width, font, align, color, z_index, timeout }
}

function monochrome(brightness: number) {
  return '#' + Math.round(brightness / 17).toString(16).repeat(6) + 'FF'
}

function rect(id: string, display: Screen, x: number, y: number, width: number, height: number, color: string, z_index = 2, radius = 0): Element {
  return { id, display, x, y, type: 'rectangle', width, height, align: 'top_left', fill: 'solid', fill_colors: [color], border_width: 0, z_index, timeout, ...(radius && { radius }) }
}

export function meterColor(value: number, reading: MeterReading) {
  const headroom = reading === 'used' ? 100 - value : value
  return headroom <= 10 ? '#FF6262FF' : headroom <= 30 ? '#FFC261FF' : '#69DC9FFF'
}

function meter(elements: Element[], id: string, x: number, y: number, width: number, value: number) {
  elements.push(rect(`${id}.track`, 'back', x, y, width, 2, dim))
  const fill = Math.round(width * Math.max(0, Math.min(100, value)) / 100)
  if (fill) elements.push(rect(`${id}.value`, 'back', x, y, fill, 2, white, 3))
}

function age(at: number, now: number): string {
  if (!at) return 'Waiting for an event'
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`
  const date = new Date(at)
  const format = date.getFullYear() === new Date(now).getFullYear() ? activityDate : activityDateWithYear
  return format.formatToParts(date).filter(part => part.type !== 'literal').map(part => part.value).join(' ')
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
  return status === 'Working' || status === 'Tool' || status === 'Steered'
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
  overviewDetail?: Preferences['overview']
  focus?: boolean
  selected?: Chat
  chatPicker?: ChatPicker
  chats: readonly Chat[]
  quota?: QuotaSample
  quotaOffset: number
  logo?: { path: string, width: number, height: number, still: boolean }
  motion?: string
  meterAnimation?: string
  pill?: string
  statusCue?: StatusCue
  codeStart?: number
  preferences?: Preferences
  menuIndex?: number
  menuEdit?: { value: string, previous: boolean, next: boolean }
  agentIndex?: number
  planIndex?: number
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

export function dashboardStatus({ selected: chat, now, liveAttention, liveTool }: Dashboard): ChatStatus {
  const observed = chat ? groupStatus(chat, now) : 'Idle'
  return liveAttention ?? (liveTool && observed !== 'Steered' && !needsAttention(observed) ? 'Tool' : observed)
}

export function render(view: Dashboard, animateMeter?: AnimateMeter, resolveViewport?: ResolveViewport): Element[] {
  const { page, selected: chat, quota, now } = view
  const saved = view.preferences ?? defaultPreferences
  const preferences = displayPreferences(saved)
  const status = dashboardStatus(view)
  const used = contextUse(chat)
  const windows = quota?.rows ?? []
  const selectedWindow = windows[view.quotaOffset] ?? windows[0]
  const elements = [rect('front.bg', 'front', 0, 0, 72, 16, black, 0), rect('back.bg', 'back', 0, 0, 160, 80, black, 0)]
  const respond = needsAttention(status)
  const native = preferences.menuStyle === 'Native'
  const menuOpen = view.menuIndex !== undefined
  const pickerLength = page === 'Usage' ? windows.length : page === 'Chats' ? view.chatPicker?.rows.length : page === 'Agents' ? chat?.agents?.length : page === 'Plan' ? chat?.plan?.length : 0
  const nativeList = native && !view.control && (menuOpen || view.focus && Boolean(pickerLength))
  const normalPage = !view.control && view.menuIndex === undefined && !respond
  // Firmware restarts marquees and players when their elements are resent
  function label(...args: Parameters<typeof text>) {
    const element = text(...args)
    elements.push(preferences.scroll ? { ...element, ...marquee, timeout: normalPage ? animationTimeout : timeout } : element)
  }
  const active = isRunning(status)
  const animatedTimeout = normalPage ? animationTimeout : timeout
  const pillActive = page === 'Overview' && !view.control && !menuOpen && view.pill && preferences.statusPill !== 'Off'
  const balanced = preferences.motionMix === 'Balanced' && pillActive
  const motion = !view.control && !menuOpen && !view.focus && !balanced && preferences.motion && view.motion && motionFor(status, chat?.tier)
  if (motion && view.motion) {
    elements.push({ id: 'front.motion', display: 'front', x: motionX, y: 0, align: 'top_left', type: 'animation', path: view.motion, section: motion, loop: true, timeout: animatedTimeout, z_index: 1 })
  }
  const logo = view.logo
  const loopLogo = preferences.animateLogo && active && !balanced
  if (!nativeList && logo && (loopLogo || logo.still)) {
    elements.push({
      // The firmware pauses a completed section's player, so resuming needs a fresh widget
      id: loopLogo ? 'front.logo' : 'front.logo.idle', display: 'front', x: Math.floor((16 - logo.width) / 2), y: Math.floor((16 - logo.height) / 2),
      type: 'animation', path: logo.path, loop: loopLogo, section: loopLogo ? undefined : 'idle', await_previous_end: loopLogo,
      align: 'top_left', z_index: 4, timeout: animatedTimeout,
    })
  } else if (!nativeList) {
    elements.push({ id: 'front.logo.still', display: 'front', x: 0, y: 0, align: 'top_left', type: 'xpmbitmap', data: stillCodex, timeout, z_index: 4 })
  }
  function front(title: string, detail: string, value?: string, color = white, width = 53, detailColor = white, centered = false, fixedDetail?: 'age' | 'prompt' | 'fixed') {
    const x = 17
    const valueWidth = width < 53 ? 18 : 23
    const showCode = centered && (preferences.statusPill === 'By status' && status === 'Tool' || preferences.statusPill === 'Code lines' && (active || respond))
    const titleX = centered ? pillX + Math.max(2, Math.round(((showCode ? 30 : pillWidth) - smallWidth(title)) / 2)) : x
    const titleWidth = centered ? pillX + pillWidth - titleX - 1 : value ? width - valueWidth - 1 : width
    label('front.title', 'front', titleX, 0, title, titleWidth, 'small', color, 'top_left', 4)
    if (value) {
      if (page === 'Settings') label('front.value', 'front', x + width, 0, value, valueWidth, 'small', white, 'top_right')
      else elements.push(text('front.value', 'front', x + width, 0, value, valueWidth, 'small', white, 'top_right'))
    }
    if (fixedDetail) elements.push(text(fixedDetail === 'fixed' ? 'front.detail' : `front.${fixedDetail}`, 'front', x, 8, detail, width, 'small', detailColor))
    else label('front.detail', 'front', x, 8, detail, width, 'small', detailColor)
  }
  function frontMeter(id: string, x: number, identity: string, value: number | undefined, reading: MeterReading = 'remaining'): boolean {
    const target: MeterAppearance | undefined = value === undefined ? undefined : { value, color: meterColor(value, reading) }
    const appearance = animateMeter && preferences.animateMeters ? animateMeter(id, identity, target, meterColor(0, reading)) : target
    if (!appearance) return false
    const width = meterWidth
    const height = meterHeight
    const bottom = 15
    elements.push(rect(`${id}.track`, 'front', x, bottom - height, width, height, dim))
    if (appearance.section && view.meterAnimation) {
      elements.push({ id: `${id}.${appearance.section}`, display: 'front', x, y: bottom - height, align: 'top_left', type: 'animation', path: view.meterAnimation, section: appearance.section, loop: false, z_index: 3, timeout })
      return true
    }
    const pixels = Math.round(width * height * Math.max(0, Math.min(100, appearance.value)) / 100)
    const rows = Math.floor(pixels / width)
    const partial = pixels % width
    if (rows) elements.push(rect(`${id}.value`, 'front', x, bottom - rows, width, rows, appearance.color, 3))
    if (partial) elements.push(rect(`${id}.partial`, 'front', x, bottom - rows - 1, partial, 1, appearance.color, 3))
    return true
  }

  const picker = view.focus ? view.chatPicker?.title ?? pickerTitles[page] : undefined
  const title = view.control ? `Codex > ${view.control.title}` : menuOpen ? `Codex > ${page}` : picker ? `${page} > ${picker}` : page === 'Overview' ? 'Codex' : page
  label('back.title', 'back', 4, 3, title, menuOpen || picker || view.control ? 142 : 110, 'bold', white, 'top_left', 5)
  elements.push(rect('back.rule', 'back', 4, 17, 142, 1, dim, 5))
  function line(index: number, value: string, color = white) {
    label(`back.line.${index}`, 'back', 4, 22 + index * 10, value, 142, 'small', color, 'top_left', index === visibleRows ? 5 : 3)
  }
  function choiceRow(index: number, y: number, name: string, distance: number, value?: string, editing?: Dashboard['menuEdit']) {
    const selected = distance === 0
    const edit = selected ? editing : undefined
    const valueWidth = value === undefined ? 0 : Math.min(78, Math.max(26, smallWidth(displayText(value)) + (edit ? 16 : 7)))
    const focused = selected && !edit
    const prominence = editing ? selected ? 153 : distance === 1 ? 102 : 68 : distance === 1 ? 187 : 119
    const visible = Math.min(1, Math.max(0, (y + 8 - 21) / 8), Math.max(0, (64 - y) / 8))
    if (focused) elements.push(rect('back.focus', 'back', 4, y - 1, 140, 9, native ? white : rowFocus, 2, native ? 3 : 0))
    if (edit) elements.push(rect('back.edit', 'back', 144 - valueWidth, y - 1, valueWidth, 9, native ? white : rowFocus, 2, native ? 3 : 0))
    const row = [`back.list.row.${index}`, 'back', 7, y, name, 136 - valueWidth, 'small', focused ? black : monochrome(prominence * visible)] satisfies Parameters<typeof label>
    if (!focused) elements.push(text(...row))
    else label(...row)
    if (value !== undefined) {
      const field = [`back.list.value.${index}`, 'back', edit ? 137 : 140, y, value, valueWidth - (edit ? 14 : 5), 'small', selected ? black : monochrome((prominence - 17) * visible), 'top_right'] satisfies Parameters<typeof label>
      if (selected) label(...field)
      else elements.push(text(...field))
    }
    if (edit) {
      label('back.edit.previous', 'back', 146 - valueWidth, y, '<', 5, 'small', edit.previous ? black : '#777777FF')
      label('back.edit.next', 'back', 139, y, '>', 5, 'small', edit.next ? black : '#777777FF')
    }
  }

  function list(key: string, selected: number, length: number, rowAt: (index: number) => { name: string, frontName?: string, value?: string }) {
    const viewport = resolveViewport?.(key, selected, length, preferences.menuStyle) ?? { first: firstVisibleRow(selected, length), thumb: 1 }
    const { first, thumb } = viewport
    if (nativeList) {
      for (let index = Math.max(0, selected - 1); index <= Math.min(length - 1, selected + 1); index++) {
        const { name, frontName, value } = rowAt(index)
        const focused = index === selected
        const edit = focused && view.menuEdit
        const y = 4 + (index - selected) * 8
        const available = edit ? 52 : 62
        const reserved = Math.min(available - 34, smallWidth(displayText(frontName ?? name)))
        const valueWidth = value ? Math.min(available - reserved, smallWidth(displayText(value)) + 1) : 0
        const valueX = (edit ? 65 : 70) - valueWidth
        const nameWidth = available - valueWidth
        const nameColor = !focused ? '#252525FF' : edit ? '#666666FF' : white
        const valueColor = !focused ? '#252525FF' : edit ? white : '#666666FF'
        if (focused) elements.push(text('front.cursor', 'front', 0, y, '>', 4, 'small', edit ? dim : white))
        const nameArgs = [`front.list.row.${index}`, 'front', 5, y, frontName ?? name, nameWidth, 'small', nameColor] satisfies Parameters<typeof label>
        if (focused && !edit) label(...nameArgs)
        else elements.push(text(...nameArgs))
        if (value) {
          const valueArgs = [`front.list.value.${index}`, 'front', valueX + valueWidth, y, value, valueWidth, 'small', valueColor, 'top_right'] satisfies Parameters<typeof label>
          if (edit) label(...valueArgs)
          else elements.push(text(...valueArgs))
        }
        if (edit) {
          elements.push(text('front.edit.previous', 'front', valueX - 5, y, '<', 4, 'small', edit.previous ? white : dim))
          elements.push(text('front.edit.next', 'front', 66, y, '>', 4, 'small', edit.next ? white : dim))
        }
      }
    }
    for (let index = Math.floor(first); index < Math.min(length, Math.ceil(first + visibleRows)); index++) {
      const { name, value } = rowAt(index)
      choiceRow(index, Math.round(22 + (index - first) * 10), name, Math.abs(selected - index), value, view.menuEdit)
    }
    if (!Number.isInteger(first)) {
      elements.push(rect('back.list.clip.top', 'back', 4, 12, 140, 9, black, 4))
      elements.push(rect('back.list.clip.bottom', 'back', 4, 64, 140, 8, black, 4))
    }
    if (native && thumb === 0) return
    for (const screen of ['front', 'back'] as const) {
      const front = screen === 'front'
      const rows = front && native ? 1 : visibleRows
      if (length <= rows || front && !native && key === 'picker:Usage') continue
      const progress = (rows === 1 ? selected : first) / (length - rows)
      const [x, y, size] = front ? [71, 1, 14] : [145, 21, 40]
      const height = Math.max(front ? 2 : 4, Math.floor(size * rows / length))
      elements.push(rect(`${screen}.scroll.track`, screen, x, y, 1, size, native ? monochrome(51 * thumb) : dim))
      elements.push(rect(`${screen}.scroll.thumb`, screen, x, y + Math.round((size - height) * progress), 1, height, monochrome(native ? 255 * thumb : 119 + 119 * thumb), 3))
    }
  }
  if (view.control) {
    front(view.control.frontTitle ?? view.control.title, view.control.front)
    view.control.lines.slice(0, 4).forEach((value, row) => {
      if (row === view.control?.choiceRow) choiceRow(row, 22 + row * 10, value, 0)
      else if (value) line(row, value)
    })
    line(4, view.control.footer, gray)
    if (view.control.holdProgress !== undefined) {
      const progress = view.control.holdProgress
      for (const [screen, x, y, width, height] of [['front', 17, 15, 53, 1], ['back', 4, 76, 142, 2]] as const) {
        elements.push(rect(`${screen}.hold.track`, screen, x, y, width, height, dim))
        const fill = Math.floor(width * progress)
        const color = screen === 'back' ? white : progress === 1 ? statusColors.Ended : accent
        if (fill) elements.push(rect(`${screen}.hold.fill`, screen, x, y, fill, height, color, 3))
      }
    }
    return elements
  }
  if (view.menuIndex !== undefined) {
    const items = pageMenu(page, saved, view.testCue, view.controlMode)
    const index = Math.min(view.menuIndex, items.length - 1)
    const selected = items[index]
    const values: Record<string, string | undefined> = {
      chooseQuota: selectedWindow && quotaLabel(selectedWindow), chooseChat: chat && chatLabel(chat), chooseAgent: chat?.agents?.[view.agentIndex ?? 0]?.name,
      browsePlan: chat?.plan?.length ? undefined : 'No steps yet',
      model: view.liveSettings?.model ?? chat?.model, effort: view.liveSettings?.effort ?? chat?.effort,
      serviceTier: view.liveSettings ? view.liveSettings.serviceTier ?? 'Default' : chat?.tier,
    }
    const edit = view.menuEdit
    const value = selected.value ?? values[selected.action]
    const detail = edit ? [edit.previous ? '<' : '', edit.value, edit.next ? '>' : ''].filter(Boolean).join(' ') : value ?? 'Start: select'
    if (!nativeList) front(selected.label, detail, undefined, white, 53, edit ? accent : white)
    list(`menu:${page}`, index, items.length, row => {
      const item = items[row]
      return { name: item.label, frontName: item.frontLabel, value: (row === index ? edit?.value : undefined) ?? item.value ?? values[item.action] }
    })
    line(4, edit ? 'Start: save / Back: cancel' : 'Start: select / Back: exit', gray)
    return elements
  }
  if (!view.focus) {
    for (const [index, title] of pages.entries()) {
      elements.push(rect(`back.pane.${index}`, 'back', 4 + 20 * index, 78, 17, 2, page === title ? rowFocus : dim))
    }
  }
  const statuses = view.chats.map(item => {
    const grouped = groupStatus(item, now)
    if (item.id !== chat?.id) return grouped
    return view.liveAttention ?? (view.liveTool && !needsAttention(grouped) ? 'Tool' : grouped)
  })
  const running = statuses.filter(isRunning).length
  const waiting = statuses.filter(needsAttention).length
  if ((page === 'Overview' || page === 'Chats' && !view.focus) && (running || waiting)) {
    label('back.chat-counts', 'back', 146, 6, `${running} run / ${waiting} wait`, 75, 'tiny', gray, 'top_right')
  }
  switch (page) {
    case 'Overview': {
      const model = [chat?.model?.replace(/^gpt-/i, ''), chat?.effort].filter(Boolean).join('·')
      const tool = respond ? undefined : status === 'Steered' ? 'New guidance' : view.liveTool ?? chat?.step
      const usage = windows.slice(0, 2).map(row => `${quotaLabel(row)} ${Math.floor(row.remaining)}%`)
      if (windows.length < 2 && used !== undefined) usage.push(`Ctx ${used}%`)
      const activity = active ? tool || chat?.heading || 'Thinking' : chat ? age(chat.activityAt, now) : 'No local chats'
      const requestHint = view.liveRequests ? 'Start: view' : 'Open Codex'
      const agents = chat?.agents ?? []
      const activeAgents = agents.filter(agent => isRunning(chatStatus(agent, now))).length
      const details: Record<Preferences['overview'], string> = {
        Activity: activity,
        Model: model || 'No model',
        Usage: usage.join(' / ') || 'No quota yet',
        Context: used === undefined ? 'No context' : `Context ${used}%`,
        Agents: `Agents ${activeAgents}/${agents.length}`,
        Chat: chat ? chatLabel(chat) : 'No local chats',
      }
      const detailMode = view.overviewDetail ?? preferences.overview
      const detail = respond ? requestHint : details[detailMode]
      const first = windows[0] && frontMeter('front.first', 62, `quota:${windows[0].id}`, windows[0].remaining)
      const second = windows[1] ? frontMeter('front.second', 67, `quota:${windows[1].id}`, windows[1].remaining)
        : chat && frontMeter('front.second', 67, `context:${chat.id}`, used, 'used')
      const pill = view.pill && pillPlayback(preferences.statusPill, status, view.statusCue, view.codeStart)
      if (pill && view.pill) {
        elements.push({ id: `front.pill.${pill.section}`, display: 'front', x: pillX, y: 0, type: 'animation', path: view.pill, ...pill, align: 'top_left', z_index: 2, timeout: view.statusCue ? timeout : animatedTimeout })
      }
      const centered = Boolean(pill && preferences.statusPill !== 'Off')
      const fixedDetail = respond ? 'prompt' : detailMode === 'Activity' && !active && chat?.activityAt ? status === 'Ended' && preferences.animateAge ? 'age' : 'fixed' : undefined
      front(status, detailMode === 'Usage' ? detail.replaceAll(' / ', '·') : detail, undefined, centered ? white : statusColors[status], first || second ? 44 : 53, white, centered, fixedDetail)
      line(0, chat ? chatLabel(chat) : 'No local chats yet')
      if (chat) {
        const action = tool ?? (status === 'Working' ? chat.heading : undefined)
        line(1, action && status !== 'Stale' ? `${status} / ${action}` : chat.title ? `${status} / ${chat.project}` : status)
        const modelLine = [chat.model, chat.effort, agents.length && chat.plan?.length ? `Agents ${activeAgents}/${agents.length}` : undefined].filter(Boolean).join(' / ')
        if (modelLine) line(2, modelLine, gray)
        const progress = chat.plan?.length ? planProgress(chat.plan) : undefined
        line(3, progress ? `Plan ${progress.count} / ${progress.current}` : agents.length ? `Agents ${activeAgents}/${agents.length}` : `Activity ${age(chat.activityAt, now)}`, gray)
      }
      if (respond) line(4, view.liveRequests ? 'Start: requests' : 'Respond in Codex', gray)
      else line(4, view.controlsOnline === false ? 'Reconnecting controls' : preferences.startAction === 'Cycle details' ? 'Start: details / OK: menu' : 'Wheel: pages / Start: menu', gray)
      break
    }
    case 'Usage': {
      if (!selectedWindow) {
        front(page, 'No quota yet')
        line(0, 'Waiting for Codex quota')
        line(2, 'Start or OK: options', gray)
        break
      }
      const reset = (preferences.reset === 'Time left' ? resetCountdown(selectedWindow, now) : resetTime(selectedWindow)) ?? 'No reset time'
      if (!nativeList) {
        front(quotaLabel(selectedWindow), view.focus ? `> ${reset}` : reset, `${Math.floor(selectedWindow.remaining)}%`, view.focus ? accent : white, 48, view.focus ? accent : white)
        frontMeter('front.meter', 67, `quota:${selectedWindow.id}`, selectedWindow.remaining)
      }
      if (view.focus) {
        const index = windows.indexOf(selectedWindow)
        list('picker:Usage', index, windows.length, offset => {
          const row = windows[offset]
          return { name: row.label, value: `${Math.floor(row.remaining)}%` }
        })
        line(4, 'Start: choose / Back: cancel', gray)
        break
      }
      const start = Math.floor(Math.max(0, windows.indexOf(selectedWindow)) / 2) * 2
      windows.slice(start, start + 2).forEach((row, index) => {
        const y = 22 + index * 24
        label(`quota.${index}.label`, 'back', 4, y, row.label, 110)
        label(`quota.${index}.percent`, 'back', 146, y, `${Math.floor(row.remaining)}%`, 30, 'small', white, 'top_right')
        meter(elements, `quota.${index}`, 4, y + 9, 142, row.remaining)
        const time = resetTime(row)
        label(`quota.${index}.reset`, 'back', 4, y + 13, time ? `Reset ${time}` : 'Reset time unavailable', 142, 'tiny', gray)
      })
      const stale = now - (quota?.at ?? 0) > 5 * 60_000
      label('back.footer', 'back', 4, 71, stale ? `Last seen ${age(quota?.at ?? 0, now)}` : 'Start: quota / OK: options', 142, 'tiny', gray)
      break
    }
    case 'Context': {
      line(0, chat ? chatLabel(chat) : 'Select a chat')
      const hasMeter = chat && frontMeter('front.meter', 67, `context:${chat.id}`, used, 'used')
      if (used === undefined || !chat?.context) {
        front(page, 'No sample yet', undefined, white, hasMeter ? 48 : 53)
        line(1, 'No context sample yet', gray)
      } else {
        const format = preferences.counts === 'Exact' ? (value: number) => value.toLocaleString('en-US') : compactTokens.format
        front(page, `${format(chat.context.used)} / ${format(chat.context.capacity)}`, `${used}%`, white, 48)
        line(1, `${used}% used  /  ${chat.context.used.toLocaleString('en-US')} of ${chat.context.capacity.toLocaleString('en-US')}`)
        meter(elements, 'back.context', 4, 44, 142, used)
        line(3, `Last sample ${age(chat.context.at, now)}`, gray)
      }
      line(4, 'Start: token count format', gray)
      break
    }
    case 'Chats': {
      const picker = view.chatPicker
      if (picker) {
        const row = picker.rows[picker.index]
        if (!nativeList) front(page, row ? `> ${row.label}` : 'Nothing here yet', row ? `${picker.index + 1}/${picker.rows.length}` : undefined, accent, 53, accent)
        list(picker.key, picker.index, picker.rows.length, index => {
          const item = picker.rows[index]
          const status = item.chat ? statuses[view.chats.indexOf(item.chat)] : undefined
          return { name: item.label, value: status ?? item.count?.toString() }
        })
        if (!row) line(0, 'No chats in this group', gray)
        line(4, 'Start: choose / Back: previous', gray)
      } else {
        const index = view.chats.findIndex(item => item.id === chat?.id)
        front(page, chat ? chatLabel(chat) : 'No local chats', index >= 0 ? `${index + 1}/${view.chats.length}` : undefined)
        const start = firstVisibleRow(index, view.chats.length)
        view.chats.slice(start, start + visibleRows).forEach((item, row) => {
          const selected = item.id === chat?.id
          const y = 22 + row * 10
          const status = statuses[start + row]
          const width = Math.max(25, smallWidth(status) + 3)
          const name = `${selected ? '> ' : ''}${chatLabel(item)}`
          if (selected) label(`back.line.${row}`, 'back', 4, y, name, 137 - width)
          else elements.push(text(`back.line.${row}`, 'back', 4, y, name, 137 - width, 'small', gray))
          elements.push(text(`back.chat.status.${row}`, 'back', 146, y, status, width, 'small', selected ? white : gray, 'top_right'))
        })
        if (!view.chats.length) line(0, 'No local chats yet')
        line(4, 'Start: choose chat / OK: options', gray)
      }
      break
    }
    case 'Agents': {
      const agents = chat?.agents ?? []
      const index = Math.min(Math.max(0, view.agentIndex ?? 0), Math.max(agents.length - 1, 0))
      const agent = agents[index]
      const inProgress = agents.filter(item => { const status = chatStatus(item, now); return isRunning(status) || needsAttention(status) }).length
      if (!nativeList) front(page, agent ? `${view.focus ? '> ' : ''}${agent.name}` : 'No agents seen', `${inProgress}/${agents.length}`, view.focus ? accent : white, 53, view.focus ? accent : white)
      if (view.focus && agent) {
        list('picker:Agents', index, agents.length, row => ({ name: agents[row].name, value: chatStatus(agents[row], now) }))
      } else if (agent) {
        const status = chatStatus(agent, now)
        const progress = agent.plan?.length ? planProgress(agent.plan) : undefined
        line(0, agent.name)
        line(1, agent.step && isRunning(status) ? `${status} / ${agent.step}` : status)
        line(2, progress ? `Plan ${progress.count} / ${progress.current}` : `Activity ${age(agent.activityAt, now)}`, gray)
        line(3, `${inProgress} active or waiting / ${agents.length} total`, gray)
      }
      if (!agent) line(0, chat ? 'No delegated agents observed' : 'Select a chat first', gray)
      line(4, view.focus ? 'Start: details / Back: cancel' : 'Start: browse / OK: options', gray)
      break
    }
    case 'Plan': {
      const plan = chat?.plan ?? []
      if (!plan.length) {
        front('Plan', 'No steps yet')
        line(0, chat ? chatLabel(chat) : 'Select a chat')
        line(1, 'No reported steps', gray)
        break
      }
      const progress = planProgress(plan)
      const selected = view.focus ? view.planIndex ?? 0 : progress.index
      const index = Math.max(0, Math.min(plan.length - 1, selected))
      if (!nativeList) front('Plan', view.focus ? plan[index].step : progress.current, progress.count)
      const marks = { pending: '-', in_progress: '>', completed: '+' }
      if (view.focus) list('picker:Plan', index, plan.length, row => ({ name: `${marks[plan[row].status]} ${plan[row].step}` }))
      else {
        const first = firstVisibleRow(index, plan.length)
        plan.slice(first, first + visibleRows).forEach((item, row) => {
          const value = `${marks[item.status]} ${item.step}`
          if (row + first === index) line(row, value)
          else elements.push(text(`back.line.${row}`, 'back', 4, 22 + row * 10, value, 142, 'small', gray))
        })
      }
      line(4, view.focus ? 'Wheel: steps / Back: exit' : `Start: browse / ${progress.count} done`, gray)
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
