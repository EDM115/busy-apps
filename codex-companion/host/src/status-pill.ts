import { encodeAnimation } from './animation.ts'
import type { Preferences } from './preferences.ts'
import type { ChatStatus } from './sessions.ts'

export type StatusPill = Preferences['statusPill']
type AnimatedPill = Exclude<StatusPill, 'Off' | 'By status'>
export type StatusCue = 'sweep' | 'brake' | 'warning'
type RGB = readonly [number, number, number]

export const pillX = 17
export const pillWidth = 43
const height = 9
const fps = 60
const cueFrames = { sweep: 50, brake: 42, warning: 36 }
const cycleFrames: Record<Exclude<AnimatedPill, 'Code lines'>, number> = { Waves: 156, 'Edge lights': 108, 'Flowing sheen': 88, 'Soft glow': 94 }
const codeStarts = 16
const framesPerLine = 30
const tints = {
  idle: [125, 141, 165],
  working: [93, 135, 255],
  tool: [43, 207, 177],
  steered: [55, 223, 255],
  question: [255, 194, 97],
  approval: [255, 104, 115],
  ended: [80, 207, 146],
  stopped: [255, 194, 97],
  error: [255, 104, 115],
} as const satisfies Record<string, RGB>
const animated = new Set(['working', 'tool', 'steered', 'question', 'approval'])
const byStatus: Record<keyof typeof tints, AnimatedPill> = {
  working: 'Waves', tool: 'Code lines', steered: 'Flowing sheen', question: 'Soft glow', approval: 'Edge lights',
  stopped: 'Flowing sheen', error: 'Edge lights', ended: 'Soft glow', idle: 'Edge lights',
}

export function pillPlayback(style: StatusPill, status: ChatStatus, cue?: StatusCue, codeStart = 0) {
  if (cue) return { section: cue, loop: false }
  if (style === 'Off') return
  const section = status === 'Stale' ? 'idle' : status.toLowerCase()
  const loop = animated.has(section)
  const code = loop && (style === 'Code lines' || style === 'By status' && status === 'Tool')
  return { section: code && codeStart ? section + codeStart : section, loop }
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
    case 'Waves': {
      const angle = (phase ?? 0) * 2 * Math.PI
      const ribbon = glow(y - 4 - 3 * Math.sin(x * .13 - angle), 1.65)
      const reflection = glow(y - 4 + 3.5 * Math.cos(x * .09 + angle), 2.4)
      return .12 + .22 * ribbon + .15 * reflection
    }
    case 'Edge lights': {
      if (!edge) return .085
      if (phase === undefined) return .35
      const distance = (y <= 4 ? x : pillWidth - 1 - x) / pillWidth - phase
      return .2 + .69 * Math.max(0, Math.cos(2 * Math.PI * distance)) ** 4
    }
    case 'Code lines': return .10
    case 'Flowing sheen': {
      const beam = phase === undefined ? 0 : .32 * glow(x + (y - 4) * .85 + 10 - phase * (pillWidth + 20), 5.5)
      return (.17 + beam) * (1.13 - y * .025) * (edge ? .82 : 1)
    }
    case 'Soft glow': {
      const breath = phase === undefined ? .38 : (1 + Math.cos(phase * 2 * Math.PI)) / 2
      const middle = 1 - Math.abs(2 * x / pillWidth - 1)
      return (.12 + .28 * breath * (.38 + .62 * middle) + .09 * (1 - Math.abs(y - 4) / 4)) * (edge ? .63 : 1)
    }
  }
}

// Seed the artwork so reconnects reuse the same file on the Bar, then randomize the playback start
function codeLines(seed: number, count: number) {
  function pick(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 0x100000000 * limit)
  }
  const lines: string[] = []
  while (lines.length < count) {
    const indent = pick(4)
    const length = 2 + pick(7 - indent)
    let line = ' '.repeat(indent) + '#'
    for (let x = 1; x < length - 1; x++) line += !line.endsWith(' ') && pick(3) === 0 ? ' ' : '#'
    line += '#'
    if (!lines.slice(-3).includes(line)) lines.push(line)
  }
  return lines
}

function writeCode(pixels: Uint32Array, tint: RGB, lines: string[], frame: number) {
  const active = Math.floor(frame / framesPerLine)
  const time = frame % framesPerLine / framesPerLine
  const lift = Math.round(2 * Math.max(0, (time - .76) / .24))
  for (let age = 0; age < 3; age++) {
    const y = 6 - age * 2 - lift
    if (y < 1) continue
    const line = lines[(active + lines.length - age) % lines.length]
    const indent = line.indexOf('#')
    const head = age ? line.length : indent + Math.floor((line.length - indent) * Math.min(1, time / .7))
    const [r, g, b] = tint.map(channel => Math.round(channel * (.88 - age * .21)))
    for (let x = 0; x < line.length; x++) {
      if (x === head) pixels[y * pillWidth + 32 + x] = 0xfff4ffff
      else if (x < head && line[x] === '#') pixels[y * pillWidth + 32 + x] = 0xff000000 | r << 16 | g << 8 | b
    }
  }
}

function pillFrame(style: AnimatedPill, tint: RGB, phase?: number, cue?: StatusCue) {
  const pixels = new Uint32Array(pillWidth * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < pillWidth; x++) {
      if (!inside(x, y)) continue
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)
      let light = brightness(style, x, y, edge, cue ? undefined : phase)
      const time = phase ?? 0
      if (cue === 'sweep') light += .46 * Math.sin(time * Math.PI) * glow(x + 6 - time * (pillWidth + 12), 5)
      if (cue === 'brake') light += .55 * (1 - time) * glow(x - 36 * (1 - (1 - time) ** 3), 5)
      if (cue === 'warning') light += (edge ? .6 : .32) * Math.sin(Math.PI * time) ** 2
      const level = Math.round(light * 48) / 48
      const cyan = style === 'Waves' && tint === tints.working ? Math.max(0, level - .19) * 144 : 0
      const red = Math.min(255, Math.round(4 + tint[0] * level))
      const green = Math.min(255, Math.round(4 + tint[1] * level + cyan))
      const blue = Math.min(255, Math.round(4 + tint[2] * level))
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
  const sections = []
  if (style !== 'Off') {
    for (const name of Object.keys(tints) as (keyof typeof tints)[]) {
      const effect = style === 'By status' ? byStatus[name] : style
      if (effect === 'Code lines' && animated.has(name)) {
        const tint = tints[name]
        const lines = codeLines(tint[0] << 16 | tint[1] << 8 | tint[2], 128)
        const background = pillFrame(effect, tint)
        const frames = Array.from({ length: (lines.length + codeStarts - 1) * framesPerLine }, (_, frame) => {
          const pixels = background.slice()
          writeCode(pixels, tint, lines, frame)
          return pixels
        })
        sections.push({ name, frames, windows: { count: codeStarts, stride: framesPerLine } })
      } else {
        const count = effect !== 'Code lines' && animated.has(name) ? cycleFrames[effect] : 1
        const frames = Array.from({ length: count }, (_, frame) => pillFrame(effect, tints[name], count === 1 ? undefined : frame / count))
        sections.push({ name, frames })
      }
    }
  }
  for (const [cue, status] of [['sweep', 'ended'], ['brake', 'stopped'], ['warning', 'error']] as const) {
    if (cue !== 'sweep' && style !== 'By status') continue
    const effect = style === 'By status' ? byStatus[status] : style
    const frames = Array.from({ length: cueFrames[cue] }, (_, frame) => {
      const phase = frame / (cueFrames[cue] - 1)
      return effect === 'Off' ? standaloneSweep(phase) : pillFrame(effect, tints[status], phase, cue)
    })
    sections.push({ name: cue, frames })
  }
  return encodeAnimation({ width: pillWidth, height, fps, sections, alpha: true })
}

export function createStatusCue() {
  let chat: string | undefined
  let previous: ChatStatus | undefined
  let codeStart = 0
  let playing: { section: StatusCue, until: number } | undefined

  function reset() {
    chat = undefined
    previous = undefined
    playing = undefined
  }

  function update(id: string | undefined, status: ChatStatus, now: number, visible: boolean, preferences: Preferences) {
    if (chat !== id || previous !== status) codeStart = (codeStart + 1 + Math.floor(Math.random() * (codeStarts - 1))) % codeStarts
    let section: StatusCue | undefined
    if (status === 'Ended' && preferences.endedSweep) section = 'sweep'
    if (status === 'Stopped' && preferences.statusPill === 'By status') section = 'brake'
    if (status === 'Error' && preferences.statusPill === 'By status') section = 'warning'
    if (!id || id !== chat || !visible || !section) playing = undefined
    else if (previous && previous !== status) playing = { section, until: now + Math.ceil(cueFrames[section] * 1000 / fps) + 150 }
    chat = id
    previous = status
    return playing && playing.until > now ? playing : undefined
  }

  return { reset, update, get codeStart() { return codeStart } }
}
