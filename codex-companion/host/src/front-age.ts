import type { Element } from './display.ts'
import type { FrontLabel } from './front-subtitle.ts'

// The five-pixel reel uses tabular digits so the suffix never moves
const digits = [
  ['###', '#.#', '#.#', '#.#', '###'], ['..#', '..#', '..#', '..#', '..#'],
  ['###', '..#', '###', '#..', '###'], ['###', '..#', '###', '..#', '###'],
  ['#.#', '#.#', '###', '..#', '..#'], ['###', '#..', '###', '..#', '###'],
  ['###', '#..', '###', '#.#', '###'], ['###', '..#', '..#', '..#', '..#'],
  ['###', '#.#', '###', '#.#', '###'], ['###', '#.#', '###', '..#', '###'],
]

const rowCount = 5
const columnWidth = 4
const width = 2 * columnWidth
const frameMs = 100
const duration = rowCount * frameMs

function strip(from: string, to: string, offset: number, color: string) {
  const before = from.padStart(2)
  const after = to.padStart(2)
  const rows = Array.from({ length: rowCount }, (_, y) => [...after].map((digit, index) => {
    const previous = before[index]
    const old = previous === ' ' ? undefined : digits[Number(previous)]
    const next = digit === ' ' ? undefined : digits[Number(digit)]
    const row = previous === digit ? next?.[y] : y + offset < rowCount ? old?.[y + offset] : next?.[y + offset - rowCount]
    return (row ?? '').padEnd(columnWidth, '.')
  }).join(''))
  return ['! XPM2', `${width} ${rowCount} 2 1`, '. c None', `# c ${color.slice(0, 7)}`, ...rows].join('\n')
}

export function createFrontAge() {
  let prior: string | undefined
  let roll: { from: string, start: number } | undefined

  function reset() { prior = undefined; roll = undefined }

  function update(label: FrontLabel, now: number): { elements: Element[], nextAt: number } {
    const after = label.text.match(/^(\d{1,2})([mh] ago)$/)
    if (prior !== label.text) {
      const before = prior?.match(/^(\d{1,2})([mh] ago)$/)
      roll = before && after && before[2] === after[2] && Number(after[1]) > Number(before[1])
        ? { from: before[1], start: now } : undefined
      prior = label.text
    }
    if (!after) return { elements: [label], nextAt: Infinity }
    if (roll && now >= roll.start + duration) roll = undefined
    const frame = roll ? Math.floor(Math.max(0, now - roll.start) / frameMs) : 0
    const [, value, suffix] = after
    const { id, display, x, y, align, z_index, timeout } = label
    return {
      elements: [
        { id: id + '.digits', display, x, y: y + 2, align, z_index, timeout, type: 'xpmbitmap', data: strip(roll?.from ?? value, value, frame, label.color) },
        { ...label, text: suffix, x: x + width, width: label.width - width },
      ],
      nextAt: roll ? roll.start + (frame + 1) * frameMs : Infinity,
    }
  }

  return { reset, update }
}
