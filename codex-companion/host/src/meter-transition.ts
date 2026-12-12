import { encodeAnimation } from './animation.ts'
import { meterColor, meterHeight, meterSteps, meterWidth, render, type Dashboard, type MeterAppearance } from './display.ts'
import type { ResolveViewport } from './list-viewport.ts'

const duration = 4000
const interval = 40
// Let the player finish its last frames before replacing the widget with the steady fill
const playerGrace = 350

type MeterState = {
  identity: string
  target?: MeterAppearance
  visible?: MeterAppearance
  change?: { from: MeterAppearance, started: number, section?: string }
}

function ease(time: number) {
  return time * time * (3 - 2 * time)
}

function blend(from: string, to: string, progress: number): string {
  if (from === to) return to
  return '#' + [1, 3, 5].map(offset => {
    const start = Number.parseInt(from.slice(offset, offset + 2), 16)
    const end = Number.parseInt(to.slice(offset, offset + 2), 16)
    return Math.round(start + (end - start) * progress).toString(16).padStart(2, '0')
  }).join('') + 'FF'
}

// A single reusable asset covers all starting levels, so resets need no per-frame Wi-Fi requests
export function meterResetAnimation() {
  const fps = 60
  const count = duration * fps / 1000
  const sections = []
  for (const kind of ['quota', 'context'] as const) {
    const reading = kind === 'quota' ? 'remaining' : 'used'
    const end = kind === 'quota' ? meterSteps : 0
    for (let start = 0; start <= meterSteps; start++) {
      if (start === end) continue
      const from = meterColor(start * 100 / meterSteps, reading)
      const to = meterColor(end * 100 / meterSteps, reading)
      const frames = Array.from({ length: count }, (_, frame) => {
        const progress = ease(frame / (count - 1))
        const fill = start + (end - start) * progress
        const rgb = Number.parseInt(blend(from, to, progress).slice(1, 7), 16)
        const pixels = new Uint32Array(meterSteps)
        for (let i = 0; i < fill; i++) {
          const row = meterHeight - 1 - Math.floor(i / meterWidth)
          const opacity = Math.round(255 * Math.min(1, fill - i))
          pixels[row * meterWidth + i % meterWidth] = opacity << 24 | rgb
        }
        return pixels
      })
      sections.push({ name: kind + start, frames })
    }
  }
  return encodeAnimation({ width: meterWidth, height: meterHeight, fps, sections, alpha: true })
}

function resetSection(identity: string, from: MeterAppearance, target?: MeterAppearance) {
  const start = Math.round(meterSteps * Math.max(0, Math.min(100, from.value)) / 100)
  if (identity.startsWith('quota:') && target && Math.round(target.value * meterSteps / 100) === meterSteps && start < meterSteps) return 'quota' + start
  if (identity.startsWith('context:') && !target && start > 0) return 'context' + start
}

export function createMeterTransition() {
  let page: string | undefined
  const meters = new Map<string, MeterState>()

  function reset() {
    page = undefined
    meters.clear()
  }

  function update(view: Dashboard, now: number, resolveViewport?: ResolveViewport) {
    // Quota identities can survive chat rotation, context identities already include the owning chat
    if (page !== view.page || view.control || view.menuIndex !== undefined) reset()
    page = view.page
    let nextAt = Infinity
    const seen = new Set<string>()
    const elements = render(view, (id, identity, target, emptyColor) => {
      seen.add(id)
      const empty = { value: 0, color: emptyColor }
      const previous = meters.get(id)
      let state: MeterState
      if (previous?.identity !== identity) state = { identity, target, visible: target }
      else if (previous.target?.value === target?.value && previous.target?.color === target?.color) state = previous
      // A fresh sample within one of the 42 fill steps must not restart the easing halfway through a reset
      else if (previous.change && Math.abs((previous.target?.value ?? 0) - (target?.value ?? 0)) <= 100 / meterSteps) state = { ...previous, target }
      else {
        const from = previous.visible ?? empty
        const section = view.meterAnimation && resetSection(identity, from, target)
        state = { identity, target, change: { from, started: now, section } }
      }

      const change = state.change
      const playing = change?.section && view.meterAnimation
      const lifetime = playing ? duration + playerGrace : duration
      if (change && now - change.started < lifetime) {
        const elapsed = Math.max(0, now - change.started)
        const time = Math.min(1, elapsed / duration)
        const progress = ease(time)
        const to = target ?? empty
        state.visible = {
          value: change.from.value + (to.value - change.from.value) * progress,
          color: blend(change.from.color, to.color, progress),
        }
        if (playing) {
          state.visible.section = change.section
          nextAt = Math.min(nextAt, change.started + lifetime)
        } else nextAt = Math.min(nextAt, change.started + (Math.floor(elapsed / interval) + 1) * interval)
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
