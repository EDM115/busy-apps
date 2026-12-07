import type { Element } from './display.ts'

type Label = Extract<Element, { type: 'text' }>
type Transition = { from: Label, started: number }
type DisplayedLabel = { target: Label, visible: Label, transition?: Transition }
const slots = ['front.title', 'front.detail'] as const
const glyphs = '01#*+=?'

function scramble(label: Label, frame: number, frames: number): Label {
  const revealed = Math.floor(label.text.length * frame / frames)
  const suffix = [...label.text.slice(revealed)].map((character, index) =>
    character === ' ' ? character : glyphs[(character.charCodeAt(0) + index + frame * 3) % glyphs.length],
  )
  return { ...label, text: label.text.slice(0, revealed) + suffix.join('') }
}

function dim(label: Label): Label {
  const alpha = Math.round(Number.parseInt(label.color.slice(-2), 16) * 0.62).toString(16).padStart(2, '0')
  return { ...label, color: label.color.slice(0, -2) + alpha }
}

export function createFrontTransition() {
  let chat: string | undefined
  const labels = new Map<string, DisplayedLabel>()

  function reset() {
    chat = undefined
    labels.clear()
  }

  function update(elements: Element[], selectedChat: string | undefined, now: number): { elements: Element[], nextAt: number } {
    if (chat !== selectedChat) reset()
    chat = selectedChat
    let nextAt = Infinity
    if (!chat) return { elements, nextAt }

    const updated = elements.map(element => {
      if (element.type !== 'text' || (element.id !== slots[0] && element.id !== slots[1])) return element
      const previous = labels.get(element.id)
      let transition = previous && previous.target.text !== element.text ? { from: previous.visible, started: now } : previous?.transition
      let visible = element
      if (transition) {
        const title = element.id === slots[0]
        const frames = title ? 6 : 2
        const duration = title ? 1000 : 220
        const frame = Math.floor(Math.max(0, now - transition.started) * frames / duration)
        if (frame < frames) {
          nextAt = Math.min(nextAt, transition.started + Math.ceil((frame + 1) * duration / frames))
          visible = title ? scramble(element, frame, frames)
            : dim(frame === 0 ? { ...element, text: transition.from.text, font: transition.from.font } : element)
        } else transition = undefined
      }
      labels.set(element.id, { target: element, visible, transition })
      return visible
    })
    return { elements: updated, nextAt }
  }

  return { reset, update }
}
