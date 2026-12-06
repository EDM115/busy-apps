export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export type QuotaWindow = {
  id: string
  label: string
  minutes?: number
  remaining: number
  resetsAt?: number
}

function windowLabel(minutes: number | undefined): string {
  if (!minutes) return 'Usage'
  if (minutes === 300) return '5 hour'
  if (minutes === 10080) return 'Weekly'
  if (minutes % 1440 === 0) return `${minutes / 1440}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

export function normalizeQuota(value: unknown): QuotaWindow[] {
  const response = object(value)
  const single = object(response.rateLimits ?? response.rate_limits ?? value)
  const buckets = new Map(Object.entries(object(response.rateLimitsByLimitId ?? response.rate_limits_by_limit_id)))
  const singleId = string(single.limitId ?? single.limit_id) ?? 'codex'
  if ((single.primary || single.secondary) && !buckets.has(singleId)) buckets.set(singleId, single)
  const windows: QuotaWindow[] = []
  for (const [bucketId, value] of buckets) {
    const bucket = object(value)
    const name = string(bucket.limitName ?? bucket.limit_name) ?? bucketId
    const rows: QuotaWindow[] = []
    for (const slot of ['primary', 'secondary']) {
      const window = object(bucket[slot])
      const used = number(window.usedPercent ?? window.used_percent)
      if (used === undefined) continue
      const duration = number(window.windowDurationMins ?? window.window_minutes)
      const minutes = duration && duration > 0 ? duration : undefined
      const reset = number(window.resetsAt ?? window.resets_at)
      const label = bucketId === 'codex' ? windowLabel(minutes) : `${name} ${windowLabel(minutes)}`
      rows.push({ id: `${bucketId}:${slot}`, label, minutes, remaining: Math.min(100, Math.max(0, 100 - used)), resetsAt: reset && reset > 0 ? reset : undefined })
    }
    rows.sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity))
    if (bucketId === 'codex') windows.unshift(...rows)
    else windows.push(...rows)
  }
  return windows
}

export type QuotaSample = { rows: QuotaWindow[], at: number }
