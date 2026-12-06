import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { render } from '../src/display.ts'

const hook = fileURLToPath(new URL('../src/permission.ts', import.meta.url))
type HookConfig = { hooks: Record<string, { hooks: { command: string, async: boolean }[] }[]> }

test('the hook setup command emits the four async observer definitions', () => {
  const { hooks }: HookConfig = JSON.parse(execFileSync(process.execPath, [hook, '--config'], { encoding: 'utf8' }))
  assert.deepEqual(Object.keys(hooks).sort(), ['Interrupt', 'PermissionRequest', 'PreModelRequest', 'Stop'])
  for (const group of Object.values(hooks)) {
    const definition = group[0]?.hooks[0]
    assert(definition)
    assert.match(definition.command, /permission\.ts/)
    assert.equal(definition.async, true)
  }
})

test('a live approval tells the user to respond in Codex', () => {
  const now = Date.now()
  const selected = { id: 'test-chat', project: 'Fixture', status: 'Approval' as const, activityAt: now }
  const elements = render({ page: 'Overview', chats: [selected], selected, quotaOffset: 0, now })
  assert(elements.some(element => element.display === 'back' && element.type === 'text' && element.text === 'Respond in Codex'))
})
