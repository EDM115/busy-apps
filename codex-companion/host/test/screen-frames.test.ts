import assert from 'node:assert/strict'
import { test } from 'node:test'
import protobuf from 'protobufjs'
import { decodeScreenFrames } from '../src/screen-frames.ts'

test('screen data expands front color runs and preserves packed rear grayscale', () => {
  const frontRuns = Buffer.from([...Array.from({ length: 9 }, () => [127, 5, 85, 200]).flat(), 9, 5, 85, 200])
  const backPixels = Buffer.alloc(6400, 0x9f)
  const packet = protobuf.Writer.create()
  packet.uint32(18).fork().uint32(82).fork()
    .uint32(16).uint32(72).uint32(24).uint32(16).uint32(32).uint32(1).uint32(50).bytes(frontRuns)
    .ldelim().ldelim()
  packet.uint32(18).fork().uint32(82).fork()
    .uint32(8).uint32(1).uint32(16).uint32(160).uint32(24).uint32(80).uint32(40).uint32(2).uint32(50).bytes(backPixels)
    .ldelim().ldelim()
  const [front, back] = decodeScreenFrames(packet.finish())
  assert.equal(front.screen, 'front')
  assert.equal(front.format, 'bgr')
  const frontPixels = Buffer.from(front.pixels, 'base64')
  assert.equal(frontPixels.length, 3456)
  assert.deepEqual([...frontPixels.subarray(-3)], [5, 85, 200])
  assert.deepEqual(back, { screen: 'back', format: 'gray4', pixels: backPixels.toString('base64') })
})
