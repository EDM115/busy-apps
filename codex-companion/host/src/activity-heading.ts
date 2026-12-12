import { object, string } from './usage.ts'

// Only accept a short, explicit heading from the user-facing summary field
export function activityHeading(summary: unknown): string | undefined {
  if (!Array.isArray(summary)) return
  for (let i = summary.length - 1; i >= 0; i--) {
    const part = summary[i]
    const text = string(part) ?? (object(part).type === 'summary_text' ? string(object(part).text) : undefined)
    if (!text) continue
    const heading = /^\s*\*\*([^*\r\n]{1,90})\*\*/.exec(text.slice(0, 100))?.[1].trim()
    if (heading) return heading
  }
}

export type SummaryState = { heading?: string, fragment?: { item: string, index: number, prefix?: string } }

export function updateHeading(state: SummaryState, method: string, params: Record<string, unknown>) {
  const item = object(params.item)
  if (method === 'item/completed' && item.type === 'reasoning') {
    state.fragment = undefined
    const heading = activityHeading(item.summary)
    if (!heading || heading === state.heading) return false
    state.heading = heading
    return true
  }
  if (method !== 'item/reasoning/summaryTextDelta' || typeof params.delta !== 'string' || typeof params.itemId !== 'string' || typeof params.summaryIndex !== 'number') return false
  let fragment = state.fragment
  if (!fragment || fragment.item !== params.itemId || fragment.index !== params.summaryIndex) {
    fragment = state.fragment = { item: params.itemId, index: params.summaryIndex, prefix: '' }
  }
  if (fragment.prefix === undefined || fragment.prefix.length >= 100) return false
  fragment.prefix += params.delta.slice(0, 100 - fragment.prefix.length)
  const heading = activityHeading([fragment.prefix])
  if (!heading) return false
  fragment.prefix = undefined
  if (heading === state.heading) return false
  state.heading = heading
  return true
}
