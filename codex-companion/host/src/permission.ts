import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { number, object, string } from './usage.ts'
import type { Chat } from './sessions.ts'

const events = ['PermissionRequest', 'PreModelRequest', 'Stop', 'Interrupt']
const codexHome = resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex'))
const suffix = createHash('sha256').update(codexHome).digest('hex').slice(0, 20)
const directory = join(tmpdir(), `busy-bar-codex-${suffix}`)
const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export async function showPermission(chat: Chat, now: number): Promise<Chat> {
  if (!sessionId.test(chat.id) || !['Working', 'Tool'].includes(chat.status)) return chat
  try {
    const signal = object(JSON.parse(await readFile(join(directory, chat.id), 'utf8')))
    const at = number(signal.at)
    if (signal.pending === true && at && now - at < 5 * 60_000 && signal.turn === chat.turnId) {
      return { ...chat, status: 'Approval', step: undefined, activityAt: Math.max(chat.activityAt, at) }
    }
  } catch { /* Missing or incomplete signals are expected */ }
  return chat
}

async function observe() {
  const at = Date.now()
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of process.stdin) {
    length += chunk.length
    if (length > 256 * 1024) return
    chunks.push(chunk)
  }
  const event = object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  const id = string(event.session_id)
  const turn = string(event.turn_id)
  const name = string(event.hook_event_name)
  if (!id || !sessionId.test(id) || !turn || !name || !events.includes(name)) return
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, id)
  const temp = `${path}.${process.pid}.tmp`
  try {
    await writeFile(temp, JSON.stringify({ at, turn, pending: name === 'PermissionRequest' }), { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

const scriptPath = fileURLToPath(import.meta.url)
if (import.meta.main ?? (process.argv[1] === scriptPath)) {
  if (process.argv.includes('--config')) {
    const quote = (path: string) => process.platform === 'win32' ? JSON.stringify(path.replaceAll('\\', '/')) : `'${path.replaceAll("'", "'\\''")}'`
    const command = `${quote(process.execPath)} ${quote(scriptPath)}`
    const hooks = Object.fromEntries(events.map(event => [event, [{ hooks: [{ type: 'command', command, async: true, timeout: 2 }] }]]))
    console.log(JSON.stringify({ hooks }, null, 2))
  } else {
    await observe().catch(() => undefined)
  }
}
