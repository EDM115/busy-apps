import { render, type Dashboard, type MeterAppearance } from './display.ts'
import type { ResolveViewport } from './list-viewport.ts'

const duration = 4000
const interval = 100

type MeterState = {
  identity: string
  target?: MeterAppearance
  visible?: MeterAppearance
  change?: { from: MeterAppearance, started: number }
}

function blend(from: string, to: string, progress: number): string {
  if (from === to) return to
  return '#' + [1, 3, 5].map(offset => {
    const start = Number.parseInt(from.slice(offset, offset + 2), 16)
    const end = Number.parseInt(to.slice(offset, offset + 2), 16)
    return Math.round(start + (end - start) * progress).toString(16).padStart(2, '0')
  }).join('') + 'FF'
}

export function createMeterTransition() {
  let page: string | undefined
  let chat: string | undefined
  const meters = new Map<string, MeterState>()

  function reset() {
    page = undefined
    chat = undefined
    meters.clear()
  }

  function update(view: Dashboard, now: number, resolveViewport?: ResolveViewport) {
    if (page !== view.page || chat !== view.selected?.id || view.control || view.menuIndex !== undefined) reset()
    page = view.page
    chat = view.selected?.id
    let nextAt = Infinity
    const seen = new Set<string>()
    const elements = render(view, (id, identity, target, emptyColor) => {
      seen.add(id)
      const empty = { value: 0, color: emptyColor }
      const previous = meters.get(id)
      let state: MeterState
      if (previous?.identity !== identity) state = { identity, target, visible: target }
      else if (previous.target?.value === target?.value && previous.target?.color === target?.color) state = previous
      else state = { identity, target, change: { from: previous.visible ?? empty, started: now } }

      const change = state.change
      if (change && now - change.started < duration) {
        const elapsed = Math.max(0, now - change.started)
        const time = elapsed / duration
        const progress = time * time * (3 - 2 * time)
        const to = target ?? empty
        state.visible = {
          value: change.from.value + (to.value - change.from.value) * progress,
          color: blend(change.from.color, to.color, progress),
        }
        nextAt = Math.min(nextAt, change.started + (Math.floor(elapsed / interval) + 1) * interval)
      } else {
        state.visible = target
        state.change = undefined
      }
      meters.set(id, state)
      return state.visible
    }, resolveViewport)
    for (const id of meters.keys()) if (!seen.has(id)) meters.delete(id)
    return { elements, nextAt }
  }

  return { reset, update }
}
