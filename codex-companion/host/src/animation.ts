type Section = { name: string, frames: Iterable<Uint32Array>, windows?: { count: number, stride: number } }

function encodeFrame(pixels: Uint32Array, alpha: boolean): Buffer {
  const runs: number[] = []
  for (let start = 0; start < pixels.length;) {
    const pixel = pixels[start]
    let end = start + 1
    while (end < pixels.length && end - start < 127 && pixels[end] === pixel) end++
    runs.push(end - start, pixel & 0xff, (pixel >>> 8) & 0xff, (pixel >>> 16) & 0xff)
    if (alpha) runs.push(pixel >>> 24)
    start = end
  }
  const header = Buffer.alloc(5)
  // Every frame uses a fully white mask, so sections can start independently
  if (alpha && runs.length >= pixels.length * 4) {
    const raw = Buffer.alloc(pixels.length * 4)
    pixels.forEach((pixel, index) => raw.writeUInt32LE(pixel, index * 4))
    header[0] = 0x10
    header.writeUInt16LE(raw.length, 3)
    return Buffer.concat([header, raw])
  }
  header[0] = 0x11
  header.writeUInt16LE(runs.length, 3)
  return Buffer.concat([header, Buffer.from(runs)])
}

export function encodeAnimation({ width, height, fps, sections, alpha = false }: { width: number, height: number, fps: number, sections: readonly Section[], alpha?: boolean }): Buffer {
  const frames: Buffer[] = []
  const index: Buffer[] = []
  const header = Buffer.alloc(34)
  const names = ['default', ...sections.flatMap(({ name, windows }) => Array.from({ length: windows?.count ?? 1 }, (_, i) => i ? name + i : name))]
  const indexSize = names.reduce((size, name) => size + 12 + name.length + 1, 0)
  const frameStart = header.length + indexSize
  let frameBytes = 0
  let largestPayload = 0

  function record(name: string, start: number, end: number, offset: number) {
    const bytes = Buffer.alloc(12 + name.length + 1)
    bytes.writeUInt32LE(start, 0)
    bytes.writeUInt32LE(end, 4)
    bytes.writeUInt32LE(offset, 8)
    bytes.write(name, 12, 'ascii')
    return bytes
  }

  for (const section of sections) {
    const start = frames.length
    const offsets: number[] = []
    const { count, stride } = section.windows ?? { count: 1, stride: 1 }
    for (const pixels of section.frames) {
      if (offsets.length < count && frames.length - start === offsets.length * stride) offsets.push(frameStart + frameBytes)
      const frame = encodeFrame(pixels, alpha)
      frames.push(frame)
      frameBytes += frame.length
      largestPayload = Math.max(largestPayload, frame.length - 5)
    }
    // Overlapping sections let the player start at different points without duplicating whole loops
    const length = frames.length - start - (count - 1) * stride
    if (length <= 0 || offsets.length !== count) throw new Error('Invalid animation window')
    for (let i = 0; i < count; i++) {
      const first = start + i * stride
      index.push(record(names[index.length + 1], first, first + length - 1, offsets[i]))
    }
  }

  // The firmware requires a default section, even when the caller uses a named section
  index.unshift(record('default', 0, frames.length - 1, frameStart))
  header.write('bicycle1')
  header[9] = width
  header[10] = height
  header[11] = alpha ? 2 : 0
  header.writeUInt16LE(largestPayload, 14)
  header[16] = fps
  header.writeUInt32LE(indexSize, 18)
  header.writeUInt32LE(frameBytes, 22)
  header.writeUInt32LE(index.length, 26)
  header.writeUInt32LE(frames.length, 30)
  return Buffer.concat([header, ...index, ...frames])
}
