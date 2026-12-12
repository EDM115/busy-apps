import { encodeAnimation } from './animation.ts'
import type { ChatStatus } from './sessions.ts'

type RGB = readonly [number, number, number]
const profiles = {
  normal: { frames: 72, particles: 9, tail: 2, direction: 'across', color: [28, 62, 126] },
  fast: { frames: 48, particles: 11, tail: 3, direction: 'across', color: [20, 118, 102] },
  ultrafast: { frames: 30, particles: 13, tail: 4, direction: 'across', color: [114, 55, 156] },
  question: { frames: 36, particles: 9, tail: 3, direction: 'down', color: [155, 94, 24] },
  approval: { frames: 26, particles: 11, tail: 4, direction: 'down', color: [163, 37, 49] },
} as const satisfies Record<string, { frames: number, particles: number, tail: number, direction: 'across' | 'down', color: RGB }>
type Motion = keyof typeof profiles
export const motionX = 18
const width = 72 - motionX
const height = 16
const fps = 24

export function motionFor(status: ChatStatus, tier?: string): Motion | undefined {
  if (status === 'Question') return 'question'
  if (status === 'Approval') return 'approval'
  if (status !== 'Working' && status !== 'Tool' && status !== 'Steered') return
  const speed = tier?.toLowerCase().replace(/[-_ ]/g, '')
  if (speed === 'ultrafast') return 'ultrafast'
  return speed === 'fast' || speed === 'priority' ? 'fast' : 'normal'
}

function framePixels(profile: typeof profiles[Motion], frame: number): Uint32Array {
  const pixels = new Uint32Array(width * height)
  const fall = profile.direction === 'down'
  const axis = fall ? height : width
  const distance = Math.floor(axis * frame / profile.frames)
  for (let particle = 0; particle < profile.particles; particle++) {
    const start = (particle * 23 + particle * particle * 7) % axis
    const lane = fall ? (particle * 13 + 3) % width : (particle * 9 + 1) % height
    for (let trail = 0; trail < profile.tail; trail++) {
      const point = (start + distance - trail + axis) % axis
      const offset = fall ? point * width + lane : lane * width + point
      const brightness = (1 - 0.23 * trail) * (particle % 4 === 0 ? 1 : 0.57)
      const [r, g, b] = profile.color.map(channel => Math.round(channel * brightness))
      pixels[offset] = Math.max(pixels[offset], (r << 16) | (g << 8) | b)
    }
  }
  return pixels
}

export function motionAnimation(): Buffer {
  const sections = Object.entries(profiles).map(([name, profile]) => ({
    name,
    frames: Array.from({ length: profile.frames }, (_, index) => framePixels(profile, index)),
  }))
  return encodeAnimation({ width, height, fps, sections })
}
