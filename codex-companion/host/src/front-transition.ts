import type { Element } from './display.ts'
import { createFrontAge } from './front-age.ts'
import { createFrontSubtitle, smallWidth, withOpacity, type FrontLabel } from './front-subtitle.ts'
import type { Preferences } from './preferences.ts'

type Effect = Exclude<Preferences['statusEffect'], 'Instant'>
type Change = { from: FrontLabel, started: number }
const timings: Record<Effect, { duration: number, frames: number }> = {
  Scramble: { duration: 1000, frames: 6 },
  'Color sweep': { duration: 480, frames: 8 },
  'Soft settle': { duration: 320, frames: 5 },
  'Pixel reveal': { duration: 340, frames: 6 },
}
const glyphs = '01#*+=?'

function scramble(label: FrontLabel, frame: number, frames: number): FrontLabel {
  const revealed = Math.floor(label.text.length * frame / frames)
  const suffix = [...label.text.slice(revealed)].map((character, index) =>
    character === ' ' ? character : glyphs[(character.charCodeAt(0) + index + frame * 3) % glyphs.length],
  )
  return { ...label, text: label.text.slice(0, revealed) + suffix.join('') }
}

function sweep(label: FrontLabel, time: number, tint: string): Element[] {
  const width = Math.min(label.width, Math.max(15, smallWidth(label.text)))
  const lead = Math.round(3 + (width + 8) * time)
  const elements: Element[] = [label]
  for (const [name, offset, end, opacity] of [['trail', 9, 3, .33], ['head', 3, 0, .93]] as const) {
    const first = Math.max(0, lead - offset)
    const last = Math.min(width, lead - end)
    if (last > first) {
      elements.push({ id: `front.effect.${name}`, display: 'front', type: 'rectangle', x: label.x + first, y: label.y + 7, width: last - first, height: 1, align: 'top_left', fill: 'solid', fill_colors: [withOpacity(tint, opacity)], border_width: 0, z_index: 3, timeout: 1 })
    }
  }
  return elements
}

export function createFrontTransition() {
  const subtitle = createFrontSubtitle()
  const age = createFrontAge()
  let scope: string | undefined
  let previousEffect: Effect | null
  let title: FrontLabel | undefined
  let change: Change | undefined

  function reset() {
    scope = undefined
    title = undefined
    change = undefined
    subtitle.reset()
    age.reset()
  }

  function update(elements: Element[], activeScope: string | undefined, now: number, choice: Preferences['statusEffect'] | null = 'Scramble', tint?: string): { elements: Element[], nextAt: number } {
    const effect = choice === 'Instant' ? null : choice
    if (scope !== activeScope || previousEffect !== effect) reset()
    scope = activeScope
    previousEffect = effect
    let nextAt = Infinity
    if (!scope) return { elements, nextAt }
    if (!elements.some(element => element.id === 'front.age')) age.reset()
    if (!elements.some(element => element.id === 'front.detail')) subtitle.reset()

    const updated = elements.flatMap(element => {
      if (element.type !== 'text') return [element]
      if (element.id === 'front.age') {
        const elapsed = age.update(element, now)
        nextAt = Math.min(nextAt, elapsed.nextAt)
        return elapsed.elements
      }
      if (element.id === 'front.detail') {
        const detail = subtitle.update(element, now)
        nextAt = Math.min(nextAt, detail.nextAt)
        return detail.elements
      }
      if (element.id !== 'front.title' || !effect) return [element]

      if (title && title.text !== element.text) change = { from: title, started: now }
      title = element
      if (!change) return [element]

      const { duration, frames } = timings[effect]
      const frame = Math.floor(Math.max(0, now - change.started) * frames / duration)
      if (frame >= frames) {
        change = undefined
        return [element]
      }
      nextAt = Math.min(nextAt, change.started + Math.ceil((frame + 1) * duration / frames))
      const time = frame / frames
      switch (effect) {
        case 'Scramble': return [scramble(element, frame, frames)]
        case 'Color sweep': return sweep(element, time, tint ?? element.color)
        case 'Soft settle': {
          if (frame <= 1) return [{ ...change.from, y: element.y - 1, color: withOpacity(change.from.color, .8 - time) }]
          const progress = (frame - 2) / (frames - 2)
          return [{ ...element, y: element.y + (frame === 2 ? 1 : 0), color: withOpacity(element.color, .74 + .26 * progress) }]
        }
        case 'Pixel reveal': {
          const progress = .26 + .74 * (1 - (1 - time) ** 2)
          const width = Math.min(element.width, Math.max(1, Math.ceil(smallWidth(element.text) * progress)))
          return [{ ...element, width, scroll_rate: 0 }]
        }
      }
    })
    return { elements: updated, nextAt }
  }

  return { reset, update, get subtitleSettledAt() { return subtitle.settledAt } }
}
