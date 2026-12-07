import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { ensureDesktopDirectory } from '../src/desktop-control.ts'

const { values } = parseArgs({ options: { app: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })

async function installedApp() {
  if (values.app) return resolve(values.app)
  for (const app of ['/Applications/ChatGPT.app', '/Applications/Codex.app']) {
    const plist = join(app, 'Contents', 'Info.plist')
    try { if (bundleProperty(plist, 'CFBundleIdentifier') === 'com.openai.codex') return app } catch { /* Try the other installed name */ }
  }
  throw new Error('Find the installed Codex app and pass its bundle path using --app')
}

function bundleProperty(plist: string, key: string) {
  return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function checkDesktopClosed(executable: string) {
  const pattern = `^${executable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`
  try { execFileSync('/usr/bin/pgrep', ['-f', pattern], { stdio: 'ignore' }) }
  catch (error) {
    if ((error as { status?: number }).status === 1) return
    throw new Error('Could not check whether Codex Desktop is already running')
  }
  throw new Error('Codex Desktop is open. Quit it normally, then run this launcher to connect the BUSY Bar bridge.')
}

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

async function launch() {
  if (process.platform !== 'darwin') throw new Error('This Codex Desktop launcher is available on macOS')
  const app = await installedApp()
  const plist = join(app, 'Contents', 'Info.plist')
  if (bundleProperty(plist, 'CFBundleIdentifier') !== 'com.openai.codex') throw new Error('Use the Codex Desktop application bundle')
  const executable = join(app, 'Contents', 'MacOS', bundleProperty(plist, 'CFBundleExecutable'))
  checkDesktopClosed(executable)
  const binary = join(app, 'Contents', 'Resources', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex')
  await access(binary, constants.X_OK).catch(() => { throw new Error('The Codex Desktop bundle is missing its executable Codex server') })
  const codexHome = resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex'))
  const directory = await ensureDesktopDirectory(codexHome)
  const wrapper = join(directory, 'codex-cli')
  const temporary = `${wrapper}.${randomUUID()}.tmp`
  const script = fileURLToPath(new URL('./desktop-cli.ts', import.meta.url))
  const command = [process.execPath, '--experimental-strip-types', script, binary, codexHome].map(shellQuote).join(' ')
  try {
    await writeFile(temporary, `#!/bin/sh\nexec ${command} "$@"\n`, { flag: 'wx', mode: 0o700 })
    await rename(temporary, wrapper)
  } finally { await rm(temporary, { force: true }) }
  execFileSync('/usr/bin/open', ['--env', `CODEX_CLI_PATH=${wrapper}`, '--env', `CODEX_HOME=${codexHome}`, '-a', app], { stdio: 'inherit' })
  console.log('Launched Codex Desktop with the BUSY Bar bridge. Run the companion with --control desktop.')
}

if (values.help) console.log('Usage: npm run desktop -- [--app /Applications/ChatGPT.app]')
else await launch().catch(error => { console.error((error as Error).message); process.exitCode = 1 })
