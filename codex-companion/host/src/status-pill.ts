import { encodeAnimation } from './animation.ts'
import type { Preferences } from './preferences.ts'
import type { ChatStatus } from './sessions.ts'

export type StatusPill = Preferences['statusPill']
type AnimatedPill = Exclude<StatusPill, 'Off'>
type RGB = readonly [number, number, number]

export const pillX = 17
export const pillWidth = 43
const height = 9
const fps = 24
const sweepFrames = 20
const sweepMs = Math.ceil(sweepFrames * 1000 / fps) + 150
const cycleFrames: Record<AnimatedPill, number> = { 'Flowing sheen': 35, 'Soft glow': 37, 'Traveling rim': 43 }
const tints = {
  idle: [125, 141, 165],
  working: [93, 135, 255],
  tool: [43, 207, 177],
  question: [255, 194, 97],
  approval: [255, 104, 115],
  ended: [80, 207, 146],
  stopped: [255, 194, 97],
  error: [255, 104, 115],
} as const satisfies Record<string, RGB>
const animated = new Set(['working', 'tool', 'question', 'approval'])

export function pillPlayback(style: StatusPill, status: ChatStatus, sweep: boolean) {
  if (sweep) return { section: 'sweep', loop: false }
  if (style === 'Off') return
  const section = status === 'Stale' ? 'idle' : status.toLowerCase()
  return { section, loop: animated.has(section) }
}

function inside(x: number, y: number) {
  if (x < 0 || x >= pillWidth || y < 0 || y >= height) return false
  const center = Math.max(4, Math.min(pillWidth - 5, x))
  return (x - center) ** 2 + (y - 4) ** 2 <= 4.15 ** 2
}

function glow(distance: number, spread: number) {
  return Math.exp(-((distance / spread) ** 2))
}

function brightness(style: AnimatedPill, x: number, y: number, edge: boolean, phase?: number): number {
  switch (style) {
    case 'Flowing sheen': {
      const beam = phase === undefined ? 0 : .32 * glow(x + (y - 4) * .85 + 10 - phase * (pillWidth + 20), 5.5)
      return (.17 + beam) * (1.13 - y * .025) * (edge ? .82 : 1)
    }
    case 'Soft glow': {
      const breath = phase === undefined ? .38 : (1 + Math.cos(phase * 2 * Math.PI)) / 2
      const middle = 1 - Math.abs(2 * x / pillWidth - 1)
      return (.12 + .28 * breath * (.38 + .62 * middle) + .09 * (1 - Math.abs(y - 4) / 4)) * (edge ? .63 : 1)
    }
    case 'Traveling rim': {
      if (!edge) return .10 + .02 * (1 - y / height)
      const alongRim = y <= 4 ? x : pillWidth - x - 1
      return .25 + (phase === undefined ? 0 : .48 * glow(alongRim - phase * pillWidth, 3.8))
    }
  }
}

function pillFrame(style: AnimatedPill, tint: RGB, phase?: number, sweep?: number) {
  const pixels = new Uint32Array(pillWidth * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < pillWidth; x++) {
      if (!inside(x, y)) continue
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)
      const flash = sweep === undefined ? 0 : .46 * Math.sin(sweep * Math.PI) * glow(x + 6 - sweep * (pillWidth + 12), 5)
      const light = brightness(style, x, y, edge, phase) + flash
      const [red, green, blue] = tint.map(channel => Math.min(255, Math.round(4 + channel * light)))
      pixels[y * pillWidth + x] = 0xff000000 | red << 16 | green << 8 | blue
    }
  }
  return pixels
}

function standaloneSweep(phase: number) {
  const pixels = new Uint32Array(pillWidth * height)
  for (let x = 0; x < pillWidth; x++) {
    const opacity = Math.round(235 * Math.sin(phase * Math.PI) * glow(x + 5 - phase * (pillWidth + 10), 4))
    if (opacity) pixels[x] = opacity << 24 | 0x69dc9f
  }
  return pixels
}

export function statusPillAnimation(style: StatusPill) {
  const sections = style === 'Off' ? [] : Object.entries(tints).map(([name, tint]) => {
    const count = animated.has(name) ? cycleFrames[style] : 1
    return { name, frames: Array.from({ length: count }, (_, frame) => pillFrame(style, tint, count === 1 ? undefined : frame / count)) }
  })
  sections.push({ name: 'sweep', frames: Array.from({ length: sweepFrames }, (_, frame) => {
    const phase = frame / (sweepFrames - 1)
    return style === 'Off' ? standaloneSweep(phase) : pillFrame(style, tints.ended, undefined, phase)
  }) })
  return encodeAnimation({ width: pillWidth, height, fps, sections, alpha: true })
}

export function createEndedSweep() {
  let chat: string | undefined
  let previous: ChatStatus | undefined
  let until = 0

  function reset() {
    chat = undefined
    previous = undefined
    until = 0
  }

  function update(id: string | undefined, status: ChatStatus, now: number, visible: boolean): number | undefined {
    if (!id || id !== chat || !visible || status !== 'Ended') until = 0
    else if (previous && previous !== 'Ended') until = now + sweepMs
    chat = id
    previous = status
    return until > now ? until : undefined
  }

  return { reset, update }
}
