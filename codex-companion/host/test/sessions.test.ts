import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { chatStatus, createSessionScanner } from '../src/sessions.ts'

const at = Date.parse('2026-12-01T10:00:00Z')
const line = (type: string, payload: object, offset = 0) => JSON.stringify({ timestamp: new Date(at + offset * 1000).toISOString(), type, payload }) + '\n'
const event = (type: string, payload: object = {}, offset = 0) => line('event_msg', { ...payload, type }, offset)

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'busy-sessions-'))
  const directory = join(home, 'sessions')
  await mkdir(directory)
  t.after(() => rm(home, { recursive: true, force: true }))
  return {
    home,
    scan: createSessionScanner(directory),
    async add(id: string, metadata: object, mtime: number, ...events: string[]) {
      const path = join(directory, `rollout-${id}.jsonl`)
      await writeFile(path, line('session_meta', { id, cwd: '/projects/Fixture', source: 'vscode', ...metadata }) + events.join(''))
      await utimes(path, (at + mtime * 1000) / 1000, (at + mtime * 1000) / 1000)
      return path
    },
  }
}

test('the scanner preserves real titles and resolves Desktop project membership before folder fallbacks', async t => {
  const { scan, add, home } = await fixture(t)
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, project_id TEXT); CREATE TABLE projects (id TEXT, name TEXT);")
  db.exec("INSERT INTO threads VALUES ('named', 'Repair runtime', 'Original title', 'new'), ('manual', NULL, 'Fallback', NULL); INSERT INTO projects VALUES ('new', 'The project');")
  db.close()
  await writeFile(join(home, 'session_index.jsonl'), ['{"id":"named","thread_name":"Old title"}', '{"id":"manual","thread_name":"Draft"}', '{"id":"manual","thread_name":"Sketch notes"}', '{"incomplete"'].join('\n'))
  await writeFile(join(home, '.codex-global-state.json'), JSON.stringify({
    'local-projects': { a: { name: 'Workspace', rootPaths: ['/projects/Fixture'] }, b: { name: 'Tools', rootPaths: ['/projects/Fixture/tools'] } },
    'projectless-thread-ids': ['manual'],
    'electron-owner-value:thread-workspace-root-hints:fixture': { worktree: '/projects/Fixture/tools' },
  }))
  await add('named', {}, 1, event('task_complete'))
  await add('manual', { originator: 'Codex Desktop' }, 2, event('task_complete'))
  await add('worktree', { originator: 'Codex Desktop', cwd: '/temporary/checkouts/branch' }, 3, event('task_started'))
  await add('cli', { source: 'cli', cwd: '/projects/Fixture-other', title: 'CLI title' }, 4, event('task_complete'))
  const found = Object.fromEntries((await scan()).map(chat => [chat.id, [chat.title, chat.project, chat.projectKey]]))
  assert.deepEqual(found.named, ['Repair runtime', 'The project', 'project:new'])
  assert.deepEqual(found.manual, ['Sketch notes', 'Projectless', null])
  assert.deepEqual(found.worktree, [undefined, 'Tools', 'project:b'])
  assert.deepEqual(found.cli, ['CLI title', 'Fixture-other', 'folder:/projects/Fixture-other'])
  await writeFile(join(home, 'session_index.jsonl'), '{"id":"manual","thread_name":"Renamed notes"}\n')
  assert.equal((await scan()).find(chat => chat.id === 'manual')?.title, 'Renamed notes')
})

test('the scanner groups newer nested subagent rollouts under their own root chats', async t => {
  const { scan, add } = await fixture(t)
  await add('first', {}, 1, event('task_started'))
  await add('second', {}, 2, event('task_started'))
  await add('third', {}, 3, event('task_complete'))
  await add('planner', {
    thread_source: 'subagent', session_id: 'first', parent_thread_id: 'first', agent_path: '/root/planner', agent_nickname: 'Morse',
    source: { subagent: { thread_spawn: { parent_thread_id: 'first', depth: 1, agent_path: '/root/planner', agent_nickname: 'Morse' } } },
  }, 4, event('task_started'), line('response_item', { type: 'custom_tool_call', call_id: 'tool-1', name: 'functions.exec' }, 1))
  await add('researcher', {
    source: { subagent: { thread_spawn: { parent_thread_id: 'planner', depth: 2, agent_path: '/root/planner/researcher' } } },
  }, 7, event('task_started'), event('task_complete', {}, 2))
  await add('implementer', {
    source: { subagent: { thread_spawn: { parent_thread_id: 'second', depth: 1, agent_nickname: 'Hopper' } } },
  }, 6, event('task_started'))
  await add('guardian', { parent_thread_id: 'first', thread_source: 'guardian_review', source: { subagent: { other: 'guardian' } } }, 8, event('task_started'))
  await add('orphan', { source: { subagent: { thread_spawn: { parent_thread_id: 'missing', depth: 1 } } } }, 9, event('task_started'))
  await add('review', { parent_thread_id: 'second', thread_source: 'subagent', source: { subagent: 'review' } }, 10, event('task_started'))

  const chats = await scan()
  assert.deepEqual(chats.map(chat => chat.id), ['first', 'second', 'third'])
  assert.deepEqual(chats[0].agents, [
    { id: 'researcher', name: 'planner/researcher', status: 'Ended', activityAt: at + 2000 },
    { id: 'planner', name: 'planner', status: 'Tool', step: 'Code Mode', activityAt: at + 1000 },
  ])
  assert.deepEqual(chats[1].agents, [{ id: 'implementer', name: 'Hopper', status: 'Working', activityAt: at }])
  assert.equal(chats[2].agents, undefined)
})

test('the scanner updates a subagent from appended events, including stop, retry and terminal error', async t => {
  const { scan, add } = await fixture(t)
  await add('root', {}, 1, event('task_started'))
  const child = await add('child', { parent_thread_id: 'root', thread_source: 'subagent', agent_nickname: 'Ada' }, 2, event('task_started', {}, 2))
  assert.equal((await scan())[0].agents?.[0].status, 'Working')

  const stopped = event('turn_aborted', { reason: 'interrupted' }, 3)
  await appendFile(child, stopped.slice(0, -1))
  assert.equal((await scan())[0].agents?.[0].status, 'Working')
  await appendFile(child, '\n')
  assert.equal((await scan())[0].agents?.[0].status, 'Stopped')

  await appendFile(child, event('task_started', {}, 4))
  const retried = (await scan())[0].agents?.[0]
  assert(retried)
  assert.equal(chatStatus(retried, at + 4000), 'Working')
  assert.equal(chatStatus(retried, at + 305_000), 'Stale')

  await appendFile(child, event('task_complete', { error: { message: 'Fixture failure' } }, 5))
  assert.deepEqual((await scan())[0].agents, [{ id: 'child', name: 'Ada', status: 'Error', activityAt: at + 5000 }])
})

test('compressed rollouts preserve recent events and nested agents, and yield to an adjacent live copy', async t => {
  const { scan, add } = await fixture(t)
  const root = await add('root', {}, 1, line('response_item', { content: 'a'.repeat(3 * 1024 * 1024) }), event('task_complete', {}, 3))
  const agent = await add('agent', { parent_thread_id: 'root', thread_source: 'subagent', agent_nickname: 'Reader' }, 2, event('task_started'), event('task_complete', {}, 2))
  for (const file of [root, agent]) {
    await writeFile(file + '.zst', zstdCompressSync(await readFile(file)))
    await rm(file)
  }
  await writeFile(root.replace('rollout-root', 'rollout-invalid') + '.zst', 'not Zstd')
  const [resting] = await scan()
  assert.equal(resting.status, 'Ended')
  assert.equal(resting.activityAt, at + 3000)
  assert.equal(resting.agents?.[0].name, 'Reader')
  await add('root', {}, 4, event('task_started', {}, 4))
  const live = await scan()
  assert.equal(live.length, 1)
  assert.equal(live[0].status, 'Working')
  assert.equal(live[0].agents?.[0].status, 'Ended')
})

test('recent child activity keeps its older root within the recent chats limit', async t => {
  const { scan, add } = await fixture(t)
  await add('older-root', {}, 0, event('task_started'))
  for (let index = 1; index <= 24; index++) await add(`root-${index}`, {}, index, event('task_complete'))
  assert.equal((await scan()).some(chat => chat.id === 'older-root'), false)

  await add('new-child', {
    source: { subagent: { thread_spawn: { parent_thread_id: 'older-root', depth: 1, agent_nickname: 'Ada' } } },
  }, 25, event('task_started', {}, 25))
  const chats = await scan()
  assert.equal(chats.length, 24)
  assert.equal(chats[0].id, 'older-root')
  assert.equal(chats[0].activityAt, at)
  assert.equal(chats[0].agents?.[0].id, 'new-child')
  assert.equal(chats.at(-1)?.id, 'root-2')
})

test('a Computer Use call is labelled by its namespace without renaming other js tools', async t => {
  const { scan, add } = await fixture(t)
  await add('computer', {}, 2, event('task_started'), line('response_item', { type: 'function_call', call_id: 'tool-1', name: 'js', namespace: 'mcp__cua_repl' }, 1))
  await add('script', {}, 1, event('task_started'), line('response_item', { type: 'function_call', call_id: 'tool-2', name: 'js', namespace: 'mcp__node_repl' }, 1))
  assert.deepEqual((await scan()).map(chat => [chat.id, chat.status, chat.step]), [['computer', 'Tool', 'Computer use'], ['script', 'Tool', 'js']])
})

test('Code Mode labels come from static calls in the rollout JavaScript', async t => {
  const { scan, add } = await fixture(t)
  const active = await add('cell', {}, 1, event('task_started'), line('response_item', {
    type: 'custom_tool_call', call_id: 'code', name: 'exec',
    input: `// tools.apply_patch('ignored')
      const sample = "tools.write_stdin({})";
      await tools.exec_command({ cmd: "private command" });
      await tools["mcp__cua_repl__js"]({});
      await tools.exec_command({});
      return sample;`,
  }, 1))
  assert.equal((await scan())[0].step, 'Shell command / Computer use')

  await appendFile(active, line('response_item', { type: 'custom_tool_call_output', call_id: 'code' }, 2))
  for (const [id, input] of [
    ['dynamic', 'await tools[chosenName]({})'],
    ['shadow', 'function run(tools) { return tools.exec_command({}) }; run(local)'],
    ['incomplete', 'await tools.exec_command({'],
  ]) {
    await appendFile(active, line('response_item', { type: 'custom_tool_call', call_id: id, name: 'exec', input }, 3))
    assert.equal((await scan())[0].step, 'Code Mode')
    await appendFile(active, line('response_item', { type: 'custom_tool_call_output', call_id: id }, 4))
  }
})
