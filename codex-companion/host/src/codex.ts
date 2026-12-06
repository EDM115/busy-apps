import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { normalizeQuota, object, string, type QuotaSample } from './usage.ts'

export type AccountQuota = QuotaSample & { account?: string }

export function readAccountQuota(signal: AbortSignal): Promise<AccountQuota> {
  const windows = process.platform === 'win32'
  const child = windows
    ? spawn('cmd.exe', ['/d', '/c', 'codex app-server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    : spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] })
  return new Promise((resolve, reject) => {
    const reader = createInterface({ input: child.stdout })
    let finished = false
    const timeout = setTimeout(() => finish(undefined, new Error('Codex usage request timed out')), 12_000)
    const abort = () => finish(undefined, new Error('Aborted'))

    function finish(sample?: AccountQuota, error?: Error) {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      reader.close()
      child.stdin.destroy()
      child.kill()
      if (sample) resolve(sample)
      else reject(error)
    }

    child.once('error', error => finish(undefined, error))
    child.stdin.on('error', error => finish(undefined, error))
    child.once('exit', () => finish(undefined, new Error('Codex App Server exited')))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    const send = (packet: Record<string, unknown>) => child.stdin.write(`${JSON.stringify(packet)}\n`)
    reader.on('line', line => {
      if (finished) return
      let message: Record<string, unknown>
      try { message = object(JSON.parse(line)) } catch { return }
      if (message.id !== 1 && message.id !== 2) return
      if (message.error) { finish(undefined, new Error('Codex usage is unavailable')); return }
      if (message.id === 1) {
        send({ method: 'initialized' })
        send({ id: 2, method: 'account/rateLimits/read' })
      } else {
        const result = object(message.result)
        finish({ rows: normalizeQuota(result), at: Date.now(), account: string(result.accountId) })
      }
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'busy_bar_codex', version: '0.1.0' } } })
  })
}
