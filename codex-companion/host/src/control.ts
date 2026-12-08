import type { CodexRequest, LiveChat, LiveSettings } from './app-server.ts'
import { object, string } from './usage.ts'

export type { CodexRequest } from './app-server.ts'

type Setting = 'model' | 'effort' | 'serviceTier'
type SettingsPatch = { model?: string, effort?: string, serviceTier?: string | null }
export type Intent =
  | { kind: 'reply', request: CodexRequest, result: unknown }
  | { kind: 'update', id: string, expected: LiveSettings, patch: SettingsPatch }
  | { kind: 'interrupt', id: string, turnId: string }

type Choice = { label: string, next: () => ControlStep, detail?: string, unchanged?: boolean }
export type ControlStep =
  | { kind: 'choose', title: string, scope: string, detail?: string, prompt?: string, choices: readonly Choice[], index: number, settings?: LiveSettings }
  | { kind: 'review', title: string, scope: string, lines: readonly string[], page: number, intent: Intent }
  | { kind: 'notice', title: string, scope: string, detail: string }

export type ControlPanel = { title: string, frontTitle?: string, front: string, lines: readonly string[], footer: string, holdProgress?: number, choiceRow?: number }

const titles: Record<Setting, string> = { model: 'Model', effort: 'Thinking level', serviceTier: 'Speed tier' }
const reviewPageSize = 3

function valueForReview(value: unknown, limit = 170): string | undefined {
  // The Bar uses ASCII glyphs. Do not offer an allow decision if review would change the text
  if (typeof value === 'string' && value.length && value.length <= limit && /^[\x20-\x7e]+$/.test(value) && value.trim()) return value
}

function reviewField(label: string, value: string): string[] {
  return [`${label}:`, ...(value.match(/.{1,22}/g) ?? []).map(part => `|${part}|`)]
}

function optionalField(label: string, value: unknown): string[] {
  const visible = valueForReview(value)
  return visible ? reviewField(label, visible) : []
}

export function approvalChoices(request: CodexRequest) {
  const { params } = request
  const decisions = Array.isArray(params.availableDecisions) ? params.availableDecisions : ['accept', 'decline']
  const choices: { label: string, result: unknown, lines: string[] }[] = []
  const reason = optionalField('Reason', params.reason)
  const cwd = valueForReview(params.cwd)
  const command = valueForReview(params.command)
  const network = object(params.networkApprovalContext)
  const host = valueForReview(network.host)
  const protocol = valueForReview(network.protocol)
  const extra = Object.values(object(params.additionalPermissions)).some(value => value != null)
  const canReviewReason = params.reason == null || !String(params.reason).trim() || Boolean(reason.length)

  if (request.method === 'item/commandExecution/requestApproval') {
    const networkOnly = params.networkApprovalContext != null
    const action = networkOnly && host && protocol ? reviewField('Network destination', `${protocol} ${host}`)
      : !networkOnly && command && cwd ? [...reviewField('Command', command), ...reviewField('Directory', cwd)] : []
    const lines = [...action, ...reason]
    if (decisions.includes('decline')) choices.push({ label: 'Deny', result: { decision: 'decline' }, lines })
    if (decisions.includes('cancel')) choices.push({ label: 'Cancel turn', result: { decision: 'cancel' }, lines: ['Cancels the current turn', ...lines] })
    if (decisions.includes('accept') && action.length && canReviewReason && !extra && (params.kind == null || params.kind === 'command' || params.kind === 'humanCommand')) {
      choices.push({ label: 'Allow once', result: { decision: 'accept' }, lines })
    }
  } else if (request.method === 'item/fileChange/requestApproval') {
    choices.push({ label: 'Deny', result: { decision: 'decline' }, lines: ['File change request', ...reason] })
  } else if (request.method === 'item/permissions/requestApproval') {
    choices.push({ label: 'Deny', result: { permissions: {}, scope: 'turn' }, lines: ['Permission request', ...reason] })
    const permissions = object(params.permissions)
    if (cwd && canReviewReason && permissions.fileSystem == null && Object.keys(permissions).every(key => key === 'network' || key === 'fileSystem')) {
      const requested = object(permissions.network)
      if (requested.enabled === true && Object.keys(requested).length === 1) {
        choices.push({ label: 'Allow this turn', result: { permissions: { network: { enabled: true } }, scope: 'turn' }, lines: ['Network access for this turn', ...reviewField('Directory', cwd), ...reason] })
      }
    }
  }
  return choices
}

type Question = { id: string, title: string, prompt: string, options: { label: string, description?: string }[] }

export function questionPicker(request: CodexRequest): Question[] | undefined {
  const raw = request.params.questions
  if (!Array.isArray(raw) || !raw.length || raw.length > 8) return
  const questions: Question[] = []
  for (const value of raw) {
    const question = object(value)
    const id = string(question.id)
    const prompt = valueForReview(question.question, 280)
    if (!id || !prompt || question.isSecret !== false || questions.some(item => item.id === id) || !Array.isArray(question.options) || !question.options.length || question.options.length > 12) return
    const options: Question['options'] = []
    for (const value of question.options) {
      const option = object(value)
      const label = valueForReview(option.label, 130)
      const description = valueForReview(option.description, 240)
      if (!label || options.some(item => item.label === label) || (option.description && !description)) return
      options.push({ label, description })
    }
    questions.push({ id, title: valueForReview(question.header, 100) ?? 'Question', prompt, options })
  }
  return questions
}

function review(title: string, scope: string, lines: string[], intent: Intent): ControlStep {
  return { kind: 'review', title, scope, lines, intent, page: 0 }
}

function choose(title: string, scope: string, choices: Choice[], context: { detail?: string, prompt?: string } = {}): ControlStep {
  return choices.length ? { kind: 'choose', title, scope, choices, index: 0, ...context } : notice(title, scope, context.detail ?? 'Open Codex')
}

export function notice(title: string, scope: string, detail: string): ControlStep {
  return { kind: 'notice', title, scope, detail }
}

function openQuestion(request: CodexRequest, scope: string, questions: Question[], selected: { label: string, description?: string }[] = []): ControlStep {
  const index = selected.length
  const question = questions[index]
  if (!question) {
    const answers = Object.fromEntries(questions.map((item, index) => [item.id, { answers: [selected[index].label] }]))
    const lines = questions.flatMap((item, index) => [
      ...reviewField(item.title, item.prompt), ...reviewField('Answer', selected[index].label), ...optionalField('Meaning', selected[index].description),
    ])
    return review('Send answers', scope, lines, { kind: 'reply', request, result: { answers } })
  }
  return choose(`Question ${index + 1}/${questions.length}`, scope, question.options.map(option => ({
    label: option.label, detail: option.description, next: () => openQuestion(request, scope, questions, [...selected, option]),
  })), { prompt: question.prompt })
}

export function requestSteps(live: Pick<LiveChat, 'requests'>, scope: string, now: number): ControlStep {
  const choices: Choice[] = live.requests.filter(request => request.expiresAt > now).map(request => {
    const item = string(request.params.itemId)
    const identity = item ? `Request ${item.slice(-10)}` : `Request ${String(request.id).slice(-10)}`
    if (request.method === 'item/tool/requestUserInput') {
      const questions = questionPicker(request)
      return { label: questions?.[0].title ?? 'Question', detail: identity, next: () => questions ? openQuestion(request, scope, questions) : notice('Question', scope, 'Answer in Codex') }
    }
    const decisionChoices = approvalChoices(request)
    const label = request.method === 'item/fileChange/requestApproval' ? 'File change' : request.method === 'item/permissions/requestApproval' ? 'Permissions' : 'Approval'
    return { label, detail: identity, next: () => choose(label, scope, [
      ...decisionChoices.map(choice => ({ label: choice.label, next: () => review(choice.label, scope, [identity, ...choice.lines], { kind: 'reply', request, result: choice.result }) })),
      { label: 'Open Codex', next: () => notice(label, scope, 'Review in Codex') },
    ], { detail: identity }) }
  })
  if (!choices.length) return notice('Requests', scope, 'No live requests')
  return choices.length === 1 ? choices[0].next() : choose('Requests', scope, choices)
}

export function settingsSteps(field: Setting, live: LiveChat, scope: string): ControlStep {
  const { settings, models, id } = live
  const title = titles[field]
  const current = models.find(model => model.id === settings.model)
  const options = field === 'model' ? models.map(model => ({ value: model.id, label: model.label }))
    : field === 'effort' ? (current?.efforts ?? []).map(value => ({ value, label: value }))
      : [{ value: null, label: 'Model default' }, ...(current?.tiers ?? []).filter(tier => tier.id !== 'default').map(tier => ({ value: tier.id, label: tier.label }))]
  const previous = field === 'serviceTier' && settings.serviceTier === 'default' ? null : settings[field] ?? null
  if ((field !== 'model' && !current) || !options.some(option => option.value !== previous)) return notice(title, scope, 'No alternatives available')
  const index = options.findIndex(option => option.value === previous)
  if (index < 0) options.unshift({ value: previous, label: previous ?? 'Default' })
  const choices = options.map(({ label, value }) => ({ label, unchanged: value === previous, next: () => {
    if (value === previous) return notice(title, scope, 'No change')
    const patch: SettingsPatch = field === 'serviceTier' ? { serviceTier: value } : value ? { [field]: value } : {}
    const wireName = field === 'model' && value !== label ? String(value) : undefined
    const lines = [`Current: ${previous ?? 'Default'}`, `Next: ${label}`, ...(wireName ? [`ID: ${wireName}`] : []), 'Applies to later turns']
    if (field === 'model') {
      const model = models.find(item => item.id === value)
      if (settings.effort && !model?.efforts.includes(settings.effort) && model?.defaultEffort) {
        patch.effort = model.defaultEffort
        lines.push(`Thinking: ${patch.effort}`)
      }
      if (settings.serviceTier && settings.serviceTier !== 'default' && !model?.tiers.some(item => item.id === settings.serviceTier)) {
        patch.serviceTier = null
        lines.push('Speed: model default')
      }
    }
    return review(title, scope, lines, { kind: 'update', id, expected: settings, patch })
  } }))
  return { kind: 'choose', title, scope, choices, index: Math.max(0, index), settings }
}

export function interruptSteps(live: LiveChat, scope: string): ControlStep {
  return live.turnId ? review('Stop turn', scope, ['Interrupt the active turn'], { kind: 'interrupt', id: live.id, turnId: live.turnId }) : notice('Stop turn', scope, 'No active turn')
}

export function canSubmit(step: ControlStep): boolean {
  return step.kind === 'review' && (step.page + 1) * reviewPageSize >= step.lines.length
}

export function moveSelection(index: number, delta: number, length: number): number {
  return Math.max(0, Math.min(length - 1, index + delta))
}

export function scrollControl(step: ControlStep, delta: number): ControlStep {
  if (step.kind === 'choose') {
    const index = moveSelection(step.index, delta, step.choices.length)
    return index === step.index ? step : { ...step, index }
  }
  if (step.kind === 'review') {
    const page = Math.max(0, Math.min(Math.ceil(step.lines.length / reviewPageSize) - 1, step.page + Math.sign(delta)))
    return page === step.page ? step : { ...step, page }
  }
  return step
}

export function advanceControl(step: ControlStep): ControlStep {
  if (step.kind === 'choose') return step.choices[step.index].next()
  if (step.kind === 'review' && !canSubmit(step)) return scrollControl(step, 1)
  return step
}

export function panelFor(step: ControlStep, hold?: number | 'expired'): ControlPanel {
  if (step.kind === 'choose') {
    const choice = step.choices[step.index]
    const position = step.choices.length > 1 ? `${step.index + 1}/${step.choices.length}` : undefined
    const frontTitle = step.prompt ?? (position ? `${step.title} ${position}` : undefined)
    const footer = position ? `Wheel ${position} / Start: select` : 'Start: select / Back'
    return { title: step.title, frontTitle, front: choice.label, lines: [step.scope, step.prompt ?? step.detail ?? '', choice.label, choice.detail ?? ''], footer, choiceRow: 2 }
  }
  if (step.kind === 'review') {
    const final = canSubmit(step)
    const index = step.page * reviewPageSize
    const count = Math.max(1, Math.ceil(step.lines.length / reviewPageSize))
    const panel = { title: step.title, lines: [step.scope, ...step.lines.slice(index, index + reviewPageSize)] }
    if (!final) return { ...panel, frontTitle: `Review ${step.page + 1}/${count}`, front: 'Wheel: next', footer: 'Wheel or Start: next page' }
    if (hold === 'expired') return { ...panel, front: 'Hold again', footer: 'Release, then hold again' }
    if (hold === 1) return { ...panel, front: 'Release', footer: 'Release START to send', holdProgress: hold }
    if (hold !== undefined) return { ...panel, front: 'Holding...', footer: 'Keep holding START', holdProgress: hold }
    return { ...panel, front: 'Hold START', footer: step.page ? 'Hold START / Back: previous' : 'Hold START / Back' }
  }
  return { title: step.title, front: step.detail, lines: [step.scope, step.detail], footer: 'Back: return' }
}
