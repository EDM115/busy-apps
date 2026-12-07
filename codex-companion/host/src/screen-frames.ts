import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { inflateSync } from 'node:zlib'
import protobuf from 'protobufjs'
import { barHeaders } from './device.ts'

// Screen fields from the BUSY Bar state stream schema
const schema = protobuf.parse(`
  syntax = "proto3";
  message State { repeated Update updates = 2; }
  message Update { Frame frame = 10; }
  message Frame {
    uint32 screen = 1;
    uint32 width = 2;
    uint32 height = 3;
    uint32 encoding = 4;
    uint32 pixelFormat = 5;
    bytes data = 6;
  }
`).root.lookupType('State')

type WireFrame = { screen: number, width: number, height: number, encoding: number, pixelFormat: number, data: Uint8Array }
export type ScreenFrame = { screen: 'front' | 'back', format: 'bgr' | 'gray8' | 'gray4', pixels: string }

export function readRearFrame(device: URL, signal: AbortSignal, token?: string): Promise<ScreenFrame> {
  return new Promise((resolve, reject) => {
    const url = new URL('/api/screen?display=1', device)
    const get = url.protocol === 'https:' ? httpsGet : httpGet
    const request = get(url, { signal, headers: barHeaders(token) }, response => {
      let payload = ''
      response.setEncoding('ascii')
      response.on('data', chunk => {
        payload += chunk
        if (payload.length > 9000) request.destroy(new Error('Unexpected rear frame size'))
      })
      response.on('error', reject)
      response.on('end', () => {
        const pixels = Buffer.from(payload, 'base64')
        if (response.statusCode !== 200 || pixels.length !== 6400) reject(new Error('Rear screen capture unavailable'))
        else resolve({ screen: 'back', format: 'gray4', pixels: pixels.toString('base64') })
      })
    })
    request.setTimeout(1500, () => request.destroy(new Error('Rear screen capture timed out')))
    request.on('error', reject)
  })
}

function expandRuns(source: Uint8Array, size: number, stride: number): Uint8Array | undefined {
  const output = new Uint8Array(size)
  let written = 0
  for (let cursor = 0; cursor < source.length;) {
    const opcode = source[cursor++]
    const copies = opcode & 0x7f
    if (!copies) continue
    const literal = (opcode & 0x80) !== 0
    const length = copies * stride
    const encoded = literal ? length : stride
    if (cursor + encoded > source.length || written + length > size) return
    const block = source.subarray(cursor, cursor + encoded)
    if (literal) output.set(block, written)
    else for (let offset = 0; offset < length; offset += stride) output.set(block, written + offset)
    written += length
    cursor += encoded
  }
  if (written === size) return output
}

export function decodeScreenFrames(packet: Uint8Array): ScreenFrame[] {
  const { updates } = schema.decode(packet) as unknown as { updates: { frame?: WireFrame }[] }
  const frames: ScreenFrame[] = []
  for (const { frame } of updates) {
    if (!frame?.data?.length || frame.screen > 1 || frame.encoding > 3) continue
    const screen = frame.screen === 0 ? 'front' : 'back'
    const [width, height] = screen === 'front' ? [72, 16] : [160, 80]
    const format = (['bgr', 'gray8', 'gray4'] as const)[frame.pixelFormat]
    if (frame.width !== width || frame.height !== height || !format) continue
    const stride = format === 'bgr' ? 3 : 1
    const size = format === 'gray4' ? width * height / 2 : width * height * stride
    const compressed = (frame.encoding & 2) !== 0
    const rle = (frame.encoding & 1) !== 0
    const bytes = compressed ? inflateSync(frame.data, { maxOutputLength: rle ? size * 2 : size }) : frame.data
    const pixels = rle ? expandRuns(bytes, size, stride) : bytes
    if (pixels?.length === size) frames.push({ screen, format, pixels: Buffer.from(pixels).toString('base64') })
  }
  return frames
}
