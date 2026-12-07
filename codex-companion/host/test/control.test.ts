import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeInputs, heldStart } from '../src/busy.ts'
import { advanceControl, approvalChoices, canSubmit, questionPicker, requestSteps, scrollControl, settingsSteps, type CodexRequest } from '../src/control.ts'

const pending = (method: string, params: Record<string, unknown>): CodexRequest => ({ id: 8, method, params, threadId: 'thread', turnId: 'turn', expiresAt: Date.now() + 10_000 })

test('Start publishes both edges, and simulated short toggles cannot qualify as a hold', () => {
  assert.deepEqual(decodeInputs(Uint8Array.from([8, 20, 18, 6, 90, 4, 10, 2, 8, 2])), [{ type: 'start', edge: 'press', at: 20 }])
  assert.deepEqual(decodeInputs(Uint8Array.from([8, 21, 18, 8, 90, 6, 10, 4, 8, 2, 16, 1])), [{ type: 'start', edge: 'release', at: 21 }])
  assert.equal(heldStart({ at: 20, receivedAt: 10 }, { at: 20, receivedAt: 1010 }), false)
  assert.equal(heldStart({ at: 20, receivedAt: 10 }, { at: 920, receivedAt: 11 }), false)
  assert.equal(heldStart({ at: 20, receivedAt: 10 }, { at: 920, receivedAt: 910 }), true)
})

test('an approval only offers one-time decisions actually available for a reviewable shell command', () => {
  const command = 'item/commandExecution/requestApproval'
  const params = { command: `printf '%s' test`, cwd: '/tmp/work', availableDecisions: ['acceptForSession', 'decline'] }
  assert.deepEqual(approvalChoices(pending(command, params)).map(choice => choice.label), ['Deny'])
  assert.deepEqual(approvalChoices(pending(command, { ...params, availableDecisions: ['accept', 'acceptForSession', 'decline'] })).map(choice => choice.label), ['Deny', 'Allow once'])
  assert.deepEqual(approvalChoices(pending(command, { ...params, availableDecisions: ['accept', 'cancel'] })).map(choice => choice.label), ['Cancel turn', 'Allow once'])
  assert.deepEqual(approvalChoices(pending(command, { ...params, command: 'hidden\nsecond command', availableDecisions: ['accept', 'decline'] })).map(choice => choice.label), ['Deny'])
})

test('finite questions keep the original option labels and hand off secret or free-text questions', () => {
  const make = (questions: unknown[]) => pending('item/tool/requestUserInput', { questions })
  const question = { id: 'color', header: 'Color', question: 'Choose a color', isSecret: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue [default]' }] }
  assert.deepEqual(questionPicker(make([question]))?.[0].options.map(choice => choice.label), ['Red', 'Blue [default]'])
  assert.equal(questionPicker(make([question, { ...question, id: 'second', isSecret: true }])), undefined)
  assert.equal(questionPicker(make([{ ...question, options: null }])), undefined)
})

test('multi-question review keeps every explicit answer and submits only after the final page', () => {
  const prompt = { header: 'Color', question: 'Choose a color', isSecret: false, options: [{ label: 'Red' }, { label: 'Blue [default]' }] }
  const request = pending('item/tool/requestUserInput', { questions: [{ ...prompt, id: 'one' }, { ...prompt, id: 'two' }] })
  let step = requestSteps({ id: 'thread', settings: { model: 'fixture' }, models: [], requests: [request] }, 'Fixture', Date.now())
  step = advanceControl(scrollControl(step, 1))
  step = advanceControl(step)
  assert(step.kind === 'review')
  assert.equal(canSubmit(step), false)
  assert.deepEqual(step.intent, { kind: 'reply', request, result: { answers: { one: { answers: ['Blue [default]'] }, two: { answers: ['Red'] } } } })
  let pages = 1
  while (!canSubmit(step) && pages < 12) { step = advanceControl(step); pages++ }
  assert(canSubmit(step) && pages > 1)
})

test('changing model reviews any incompatible effort or speed reset', () => {
  const settings = { model: 'old', effort: 'ultra', serviceTier: 'priority' }
  const model = { id: 'new', label: 'New', efforts: ['medium'], defaultEffort: 'medium', tiers: [] }
  const step = advanceControl(settingsSteps('model', { id: 'thread', settings, models: [model], requests: [] }, 'Fixture'))
  assert(step.kind === 'review')
  assert.deepEqual(step.intent, { kind: 'update', id: 'thread', expected: settings, patch: { model: 'new', effort: 'medium', serviceTier: null } })
  assert(step.lines.some(line => line.includes('Speed: model default')))
})
