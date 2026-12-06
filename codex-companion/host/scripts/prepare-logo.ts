import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [gif, output] = process.argv.slice(2)
if (!gif) {
  console.error('Usage: npm run logo -- path/to/logo.gif [output.anim]')
  process.exit(1)
}

const destination = output ? resolve(output) : fileURLToPath(new URL('../assets/logo.anim', import.meta.url))
const firmware = 'https://raw.githubusercontent.com/busy-app/busybar-firmware/2847aa037360490a2e7806fcc5c03f2ac3544bb3/scripts/'
const temp = await mkdtemp(join(tmpdir(), 'busy-codex-logo-'))
try {
  const source = join(temp, 'source')
  await Promise.all([mkdir(source), mkdir(join(temp, 'flipper')), mkdir(dirname(destination), { recursive: true })])
  await Promise.all(['seq2anim.py', 'flipper/app.py', 'flipper/rle.py'].map(async name => {
    const response = await fetch(new URL(name, firmware), { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`BUSY animation converter download failed: HTTP ${response.status}`)
    await writeFile(join(temp, name), await response.text())
  }))

  const filters = 'fps=60,format=rgba,colorkey=0xFFFFFF:0.12:0.08'
  execFileSync('ffmpeg', ['-v', 'error', '-i', resolve(gif), '-vf', filters, '-start_number', '0', join(source, 'frame_%06d.png')], { stdio: 'inherit' })
  const encoder = fileURLToPath(new URL('./encode-logo.py', import.meta.url))
  execFileSync('uv', ['run', '--python', '3.14', '--with', 'pillow', '--with', 'colorlog', 'python', encoder, temp], { cwd: temp, stdio: 'inherit' })
  await copyFile(join(temp, 'logo.anim'), destination)
  console.log(`Created ${destination}`)
} finally {
  await rm(temp, { recursive: true, force: true })
}
