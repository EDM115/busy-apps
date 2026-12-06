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
  if (status !== 'Working' && status !== 'Tool') return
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

function encodeFrame(pixels: Uint32Array): Buffer {
  const runs: number[] = []
  for (let start = 0; start < pixels.length;) {
    const pixel = pixels[start]
    let end = start + 1
    while (end < pixels.length && end - start < 127 && pixels[end] === pixel) end++
    runs.push(end - start, pixel & 0xff, (pixel >> 8) & 0xff, pixel >> 16)
    start = end
  }
  // The sparse frames use BGR RLE runs with a fully white mask, so every frame is independent
  const header = Buffer.alloc(5)
  header[0] = 0x11
  header.writeUInt16LE(runs.length, 3)
  return Buffer.concat([header, Buffer.from(runs)])
}

export function motionAnimation(): Buffer {
  const frames: Buffer[] = []
  const sections: Buffer[] = []
  const animationHeader = Buffer.alloc(34)
  const namedProfiles = Object.entries(profiles)
  const names = ['default', ...namedProfiles.map(([name]) => name)]
  const sectionsSize = names.reduce((size, name) => size + 12 + name.length + 1, 0)
  const frameStart = animationHeader.length + sectionsSize
  let frameBytes = 0
  let largestPayload = 0

  function section(name: string, start: number, end: number, offset: number) {
    const bytes = Buffer.alloc(12 + name.length + 1)
    bytes.writeUInt32LE(start, 0)
    bytes.writeUInt32LE(end, 4)
    bytes.writeUInt32LE(offset, 8)
    bytes.write(name, 12, 'ascii')
    return bytes
  }

  for (const [name, profile] of namedProfiles) {
    sections.push(section(name, frames.length, frames.length + profile.frames - 1, frameStart + frameBytes))
    for (let i = 0; i < profile.frames; i++) {
      const frame = encodeFrame(framePixels(profile, i))
      frames.push(frame)
      frameBytes += frame.length
      largestPayload = Math.max(largestPayload, frame.length - 5)
    }
  }

  // The firmware requires a default section, even when the caller uses a named section
  sections.unshift(section('default', 0, frames.length - 1, frameStart))
  animationHeader.write('bicycle1')
  animationHeader[9] = width
  animationHeader[10] = height
  animationHeader.writeUInt16LE(largestPayload, 14)
  animationHeader[16] = fps
  animationHeader.writeUInt32LE(sectionsSize, 18)
  animationHeader.writeUInt32LE(frameBytes, 22)
  animationHeader.writeUInt32LE(sections.length, 26)
  animationHeader.writeUInt32LE(frames.length, 30)
  return Buffer.concat([animationHeader, ...sections, ...frames])
}
