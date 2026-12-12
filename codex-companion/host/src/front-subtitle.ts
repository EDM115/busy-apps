import type { Element } from './display.ts'

export type FrontLabel = Extract<Element, { type: 'text' }>
type Run = { text: string, color: string, left: number, right: number }
type Handoff = { outgoing: Run[], distance: number, speed: number, started: number, duration: number }
type Subtitle = { label: FrontLabel, since: number, handoff?: Handoff }

const frameMs = 65
const gap = 7

// Pixel advances for BUSY firmware 1.5.1's small font, from ASCII space through tilde
const advances = [
  2, 2, 4, 6, 4, 5, 5, 2, 3, 3, 4, 4, 2, 3, 2, 3,
  4, 3, 4, 4, 4, 4, 4, 4, 4, 4, 2, 3, 4, 4, 4, 4,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 2, 4, 5, 4, 6, 5, 5,
  5, 5, 5, 5, 4, 5, 4, 6, 4, 4, 4, 3, 3, 3, 4, 4,
  4, 4, 4, 4, 4, 4, 3, 4, 4, 2, 3, 4, 2, 6, 4, 4,
  4, 4, 3, 4, 3, 4, 4, 6, 4, 4, 4, 4, 2, 4, 5,
]

export function smallWidth(text: string) {
  let width = 0
  for (const char of text) width += char === '·' ? 2 : advances[char.charCodeAt(0) - 32] ?? 4
  return width
}

export function withOpacity(color: string, opacity: number) {
  return color.slice(0, -2) + Math.round(Number.parseInt(color.slice(-2), 16) * opacity).toString(16).padStart(2, '0')
}

function run(label: FrontLabel, left: number): Run {
  return { text: label.text, color: label.color, left, right: left + smallWidth(label.text) }
}

function position(subtitle: Subtitle, now: number): { runs: Run[], speed: number, nextAt: number, moving: boolean } {
  const { label, handoff, since } = subtitle
  if (handoff && now < since) {
    const { distance, speed, started, duration } = handoff
    const time = Math.max(0, (now - started) / duration)
    const remaining = 1 - time
    const offset = distance * time ** 2 * (3 - 2 * time) + speed * duration * time * remaining ** 2
    const velocity = 6 * distance * time * remaining / duration + speed * remaining * (1 - 3 * time)
    const incoming = run(label, distance)
    incoming.color = withOpacity(incoming.color, Math.min(1, time * 4))
    const runs = [...handoff.outgoing, incoming].map(item => ({ ...item, left: item.left - offset, right: item.right - offset }))
    return { runs, speed: velocity, nextAt: Math.min(since, now + frameMs), moving: true }
  }

  const width = smallWidth(label.text)
  if (!label.scroll_rate || width <= label.width) return { runs: [run(label, 0)], speed: 0, nextAt: Infinity, moving: false }
  const speed = label.scroll_rate / 60_000
  const startsAt = since + (label.scroll_start_delay ?? 0)
  const cycle = width + gap
  const travel = cycle / speed
  const elapsed = Math.max(0, now - startsAt) % (travel + (label.scroll_repeat_delay ?? 0))
  const resting = elapsed >= travel
  const offset = resting ? 0 : elapsed * speed
  const resumeAt = resting ? now + travel + (label.scroll_repeat_delay ?? 0) - elapsed : startsAt
  return {
    runs: [run(label, -offset), run(label, cycle - offset)],
    speed: now >= resumeAt ? speed : 0,
    nextAt: now < resumeAt ? resumeAt : now + frameMs,
    moving: true,
  }
}

export function createFrontSubtitle() {
  let current: Subtitle | undefined

  function reset() { current = undefined }

  function update(label: FrontLabel, now: number): { elements: Element[], nextAt: number } {
    const prior = current?.label
    if (!current || !prior || prior.x !== label.x || prior.y !== label.y || prior.width !== label.width || prior.font !== label.font || prior.scroll_rate !== label.scroll_rate) {
      current = { label, since: now }
    } else if (prior.text !== label.text) {
      if (!label.scroll_rate) current = { label, since: now }
      else {
        const previous = position(current, now)
        const outgoing = previous.runs.filter(item => item.right > 0 && item.left < label.width)
        const edge = Math.max(0, ...outgoing.map(item => item.right))
        const distance = edge + gap
        const duration = Math.max(420, 320 + distance * 11)
        const speed = Math.max(0, Math.min(previous.speed, 2.5 * distance / duration))
        current = { label, since: now + duration, handoff: { outgoing, distance, speed, started: now, duration } }
      }
    } else current.label = label

    if (now >= current.since) current.handoff = undefined
    const { runs, nextAt, moving } = position(current, now)
    if (!moving) return { elements: [label], nextAt }

    const { scroll_rate: _rate, scroll_start_delay: _start, scroll_repeat_delay: _repeat, ...fixed } = label
    const elements: Element[] = []
    let overlapsLogo = false
    for (const item of runs) {
      const left = Math.round(item.left)
      const right = Math.min(label.width, Math.round(item.right))
      if (right <= 0 || left >= label.width || right <= left || item.color.endsWith('00')) continue
      overlapsLogo ||= left < 0
      const id = elements.length ? `${label.id}.part.${elements.length}` : label.id
      elements.push({ ...fixed, id, type: 'text', x: label.x + left, width: right - left, text: item.text, color: item.color, z_index: 2 })
    }
    if (overlapsLogo) {
      elements.push({ id: 'front.detail.clip', display: 'front', type: 'rectangle', x: 0, y: label.y, width: label.x, height: 16 - label.y, align: 'top_left', fill: 'solid', fill_colors: ['#000000FF'], border_width: 0, z_index: 3, timeout: label.timeout })
    }
    return { elements, nextAt }
  }

  return { reset, update, get settledAt() { return current?.since } }
}
