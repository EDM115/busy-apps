import type { ChatStatus } from './sessions.ts'

export const alerts = ['Question', 'Approval', 'Ended', 'Error', 'Stopped', 'Steered'] as const
export type Alert = typeof alerts[number]
export const alertColors: Record<Alert, string> = {
  Steered: '#37DFFFFF',
  Question: '#FFD000FF', Approval: '#FF1616FF', Ended: '#00E442FF', Error: '#FF28B2FF', Stopped: '#FF7700FF',
}

export function isAlert(status: ChatStatus): status is Alert {
  return Object.hasOwn(alertColors, status)
}

const melodies: Record<Alert, [hz: number, milliseconds: number][]> = {
  Steered: [[740, 65], [0, 25], [988, 95]],
  Question: [[587, 105], [0, 38], [784, 160]],
  Approval: [[440, 90], [0, 65], [440, 90], [0, 45], [523, 145]],
  Ended: [[523, 105], [659, 105], [784, 215]],
  Error: [[523, 105], [392, 110], [294, 200]],
  Stopped: [[440, 120], [0, 35], [330, 195]],
}

export function alertSound(alert: Alert): Buffer {
  const rate = 44_100
  const notes = melodies[alert].map(([hz, ms]) => ({ hz, samples: Math.round(rate * ms / 1000) }))
  const pcm = Buffer.alloc(notes.reduce((sum, note) => sum + note.samples * 2, 0))
  let offset = 0
  // The speaker takes raw little-endian 16-bit mono PCM, without a WAV header
  for (const { hz, samples } of notes) {
    for (let i = 0; i < samples; i++) {
      const seconds = i / rate
      const phase = 2 * Math.PI * hz * seconds
      const envelope = Math.min(1, i / (rate * 0.008), (samples - 1 - i) / (rate * 0.028)) * Math.exp(-7 * seconds)
      const wave = Math.sin(phase) + 0.21 * Math.sin(phase * 2) + 0.08 * Math.sin(phase * 3)
      pcm.writeInt16LE(Math.round(6500 * envelope * wave), offset)
      offset += 2
    }
  }
  return pcm
}
