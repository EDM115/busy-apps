import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { constants } from 'node:os'
import { openDesktopRelay } from '../src/desktop-control.ts'

const [binary, codexHome, ...args] = process.argv.slice(2)

function usesDesktopStdio(argv: string[]) {
  let index = 0
  while (argv[index]?.startsWith('-')) index += ['-c', '--config', '--enable', '--disable'].includes(argv[index]) ? 2 : 1
  if (argv[index] !== 'app-server') return false
  // The Desktop launcher invokes the serving command. Delegate daemon and generator subcommands unchanged
  const excluded = ['daemon', 'proxy', 'generate-ts', 'generate-json-schema', 'help', '-h', '--help', '--version']
  return !argv.slice(index + 1).some(value => excluded.includes(value) || value.startsWith('--listen'))
}

function supervise(child: ChildProcess): Promise<number> {
  const stop = (signal: NodeJS.Signals) => { if (child.exitCode === null) child.kill(signal) }
  const interrupt = () => stop('SIGINT')
  const terminate = () => stop('SIGTERM')
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve(code ?? (signal ? 128 + constants.signals[signal] : 1)))
  }).finally(() => {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
  })
}

async function run() {
  if (!binary || !codexHome) throw new Error('The companion launcher must supply the Desktop server and profile path')
  if (!usesDesktopStdio(args)) return supervise(spawn(binary, args, { stdio: 'inherit' }))

  let child: ReturnType<typeof spawn> | undefined
  function writeToCodex(line: string) {
    if (!child?.stdin?.writable || child.exitCode !== null) throw new Error('Codex Desktop server disconnected')
    return child.stdin.write(`${line}\n`)
  }

  const relay = await openDesktopRelay(codexHome, writeToCodex).catch(error => {
    console.error(`BUSY Bar bridge unavailable: ${error.message}`)
    return undefined
  })
  if (!relay) return supervise(spawn(binary, args, { stdio: 'inherit' }))

  const server = child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const exited = supervise(server)
  const desktop = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const codex = createInterface({ input: server.stdout, crlfDelay: Infinity })
  const stop = () => { if (server.exitCode === null) server.kill() }
  server.stdin.on('error', stop)
  process.stdout.on('error', stop)

  async function sendToCodex() {
    try {
      for await (const line of desktop) {
        if (relay!.fromDesktop(line) && !writeToCodex(line)) await once(server.stdin, 'drain')
      }
    } finally { server.stdin.end() }
  }
  async function sendToDesktop() {
    for await (const line of codex) {
      relay!.fromServer(line)
      // Desktop still sees every outgoing server message, including the mirrored requests
      if (!process.stdout.write(`${line}\n`)) await once(process.stdout, 'drain')
    }
  }

  const upstream = sendToCodex().catch(stop)
  const downstream = sendToDesktop().catch(stop)
  try {
    return await exited
  } finally {
    desktop.close()
    process.stdin.pause()
    await relay.close()
    await Promise.allSettled([upstream, downstream])
  }
}

try { process.exitCode = await run() }
catch (error) { console.error((error as Error).message); process.exitCode = 1 }
