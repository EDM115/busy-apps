import { object, string } from './usage.ts'

export type PlanStep = { step: string, status: 'pending' | 'in_progress' | 'completed' }

export function readPlan(raw: unknown): PlanStep[] | undefined {
  if (!Array.isArray(raw) || raw.length > 100) return
  const steps: PlanStep[] = []
  for (const entry of raw) {
    const { step, status } = object(entry)
    const text = string(step)?.trim().replace(/\s+/g, ' ')
    const state = status === 'inProgress' ? 'in_progress' : status
    if (!text || (state !== 'pending' && state !== 'completed' && state !== 'in_progress')) return
    steps.push({ step: text.slice(0, 180), status: state })
  }
  return steps
}

export function planProgress(plan: readonly PlanStep[]) {
  const completed = plan.filter(item => item.status === 'completed').length
  const active = plan.findIndex(item => item.status === 'in_progress')
  const index = active < 0 ? plan.findIndex(item => item.status === 'pending') : active
  return { count: `${completed}/${plan.length}`, index: index < 0 ? Math.max(0, plan.length - 1) : index, current: plan[index]?.step ?? 'Plan complete' }
}
