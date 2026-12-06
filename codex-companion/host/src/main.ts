import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { BusyBar, type BarInput } from './busy.ts'
import { readAccountQuota, type AccountQuota } from './codex.ts'
import { pages, redrawInterval, render, type Dashboard } from './display.ts'
import { alertColors, alerts, alertSound, isAlert, type Alert } from './feedback.ts'
import { readLogoInfo } from './logo.ts'
import { motionAnimation } from './motion.ts'
import { showPermission } from './permission.ts'
import { defaultPreferences, isPreference, nextPreference, pageMenu, readPreferences, writePreferences } from './preferences.ts'
import { chatStatus, createSessionScanner, type Chat, type ChatStatus } from './sessions.ts'
import type { QuotaSample } from './usage.ts'

const defaultDevice = 'http://10.0.4.20'
const defaultLogo = new URL('../assets/logo.anim', import.meta.url)

function currentQuota(chats: Chat[], accountQuota: AccountQuota | undefined): QuotaSample | undefined {
  if (accountQuota && Date.now() - accountQuota.at < 5 * 60_000) return accountQuota
  let latest: QuotaSample | undefined = accountQuota
  for (const chat of chats) {
    if (accountQuota?.account && accountQuota.account !== chat.account) continue
    if (chat.quota && (!latest || chat.quota.at > latest.at)) latest = chat.quota
  }
  return latest
}

async function main() {
  const { values } = parseArgs({ allowNegative: true, options: {
    device: { type: 'string' }, logo: { type: 'string' }, sound: { type: 'boolean' }, preview: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) {
    console.log(`Codex Companion for BUSY Bar
  --device URL    BUSY Bar base URL, defaults to ${defaultDevice}
  --logo FILE     A BUSY .anim logo up to 16x16 pixels, defaults to assets/logo.anim
  --sound / --no-sound   Override the saved sound setting for this run
  --preview       Print the current dashboard summary without connecting to a Bar
  -h, --help      Show these options`)
    return
  }

  const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex')
  const scan = createSessionScanner(join(codexHome, 'sessions'))
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    if (values.preview) {
      const [scanned, quota] = await Promise.all([scan(), readAccountQuota(signal).catch(() => undefined)])
      const now = Date.now()
      const chats = await Promise.all(scanned.map(chat => showPermission(chat, now)))
      console.table(chats.map(chat => ({ project: chat.project, client: chat.client, status: chatStatus(chat, now), model: chat.model, effort: chat.effort, contextUsed: chat.context?.used, contextCapacity: chat.context?.capacity })))
      console.table(currentQuota(chats, quota)?.rows.map(row => ({ window: row.label, remaining: `${Math.floor(row.remaining)}%`, resets: row.resetsAt ? new Date(row.resetsAt * 1000).toLocaleString() : 'Unavailable' })) ?? [])
      return
    }

    const url = new URL(values.device ?? defaultDevice)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP(S) device URL without credentials')
    const bar = new BusyBar(url)
    const logoBytes = await readFile(values.logo ?? defaultLogo).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && !values.logo) return undefined
      throw error
    })
    const animation = logoBytes && { bytes: Uint8Array.from(logoBytes), ...readLogoInfo(logoBytes) }
    const preferencePath = join(codexHome, 'busy-bar-settings.json')
    let preferences = await readPreferences(preferencePath).catch(error => {
      console.error(`BUSY settings unavailable: ${error.message}`)
      return { ...defaultPreferences }
    })
    let soundOverride = values.sound
    const currentPreferences = () => ({ ...preferences, sound: soundOverride ?? preferences.sound })
    let preferenceWrite = Promise.resolve()

    let wakeup: AbortController | undefined
    const wake = () => wakeup?.abort()

    let quota: AccountQuota | undefined
    let quotaRequest: Promise<void> | undefined
    let quotaDue = 0
    function refreshQuota() {
      if (quotaRequest) return
      quotaDue = Date.now() + 90_000
      quotaRequest = readAccountQuota(signal).then(sample => { quota = sample; wake() }).catch(() => undefined).finally(() => { quotaRequest = undefined })
    }

    let chats: Chat[] = []
    let selectedId: string | undefined
    let pageIndex = 0
    let focus = false
    let menuIndex: number | undefined
    let testCueIndex = 0
    let quotaOffset = 0
    let mode: number | undefined
    let controlsOnline = false
    let logo: Dashboard['logo']
    let logoFailed = false
    let motion: string | undefined
    let motionData: Buffer | undefined
    let motionRequest: Promise<void> | undefined
    let motionRetryAt = 0
    let audioRequest: Promise<void> = Promise.resolve()
    let pendingAlert: { kind: Alert, chatId?: string } | undefined
    let waitingForBar = false
    let drawDue = 0
    const canDraw = () => mode === undefined || mode === 3
    const cycle = (index: number, delta: number, length: number) => ((index + delta) % length + length) % length
    const visibleChats = () => preferences.order === 'Name' ? chats.toSorted((a, b) => a.project.localeCompare(b.project, 'en')) : chats

    function activateMenu(page: typeof pages[number], index: number) {
      const current = currentPreferences()
      const action = pageMenu(page, current, alerts[testCueIndex])[index].action
      if (isPreference(action)) {
        preferences = nextPreference(action === 'sound' ? current : preferences, action)
        if (action === 'sound') soundOverride = undefined
        const snapshot = preferences
        preferenceWrite = preferenceWrite.then(() => writePreferences(preferencePath, snapshot)).catch(error => console.error(`BUSY settings were not saved: ${error.message}`))
      } else if (action === 'refreshQuota') {
        refreshQuota()
        menuIndex = undefined
      } else if (action === 'chooseQuota' || action === 'chooseChat') {
        focus = action === 'chooseChat' ? chats.length > 0 : Boolean(currentQuota(chats, quota)?.rows.length)
        menuIndex = undefined
      } else if (action === 'nextCue') testCueIndex = cycle(testCueIndex, 1, alerts.length)
      else pendingAlert = { kind: alerts[testCueIndex] }
    }

    function playAlert(kind: Alert, test: boolean) {
      audioRequest = audioRequest.then(async () => {
        if (signal.aborted || !canDraw() || waitingForBar || (!test && !currentPreferences().sound)) return
        const path = await bar.upload(alertSound(kind), kind.toLowerCase(), 'snd')
        if (!signal.aborted && canDraw() && !waitingForBar && (test || currentPreferences().sound)) await bar.play(path)
      }).catch(error => console.error(`BUSY sound unavailable: ${error.message}`))
    }

    function receive(event: BarInput) {
      if (event.type === 'mode') {
        mode = event.position
        focus = false
        menuIndex = undefined
        drawDue = 0
        wake()
        return
      }
      if (!canDraw()) return
      const page = pages[pageIndex]
      if (menuIndex !== undefined) {
        if (event.type === 'wheel') menuIndex = cycle(menuIndex, event.delta, pageMenu(page, currentPreferences()).length)
        else if (event.key === 'ok') activateMenu(page, menuIndex)
        else menuIndex = undefined
      } else if (event.type === 'wheel') {
        if (focus && page === 'Chats') {
          const ordered = visibleChats()
          if (ordered.length) {
            const index = Math.max(0, ordered.findIndex(chat => chat.id === selectedId))
            selectedId = ordered[cycle(index, event.delta, ordered.length)].id
          }
        } else if (focus && page === 'Usage') {
          const length = currentQuota(chats, quota)?.rows.length ?? 0
          if (length) quotaOffset = cycle(quotaOffset, event.delta, length)
        } else pageIndex = cycle(pageIndex, event.delta, pages.length)
      } else if (event.key === 'ok' && ((page === 'Chats' && chats.length) || (page === 'Usage' && currentQuota(chats, quota)?.rows.length))) {
        focus = !focus
      } else if (event.key === 'back') {
        if (focus) focus = false
        else pageIndex = 0
      } else if (event.key === 'start') {
        focus = false
        menuIndex = 0
      }
      wake()
    }

    const input = bar.listen(signal, receive, online => {
      controlsOnline = online
      if (online) {
        mode = undefined
        bar.forgetAssets()
        logo = undefined
        logoFailed = false
        motion = undefined
        motionRetryAt = 0
        drawDue = 0
      }
      wake()
    })
    let scanDue = 0
    let lastFrame = ''
    let lastError = ''
    let lastScanError = ''
    let lastAlert = 0
    let statuses = new Map<string, ChatStatus>()
    console.log(`Codex Companion is watching local chats and BUSY Bar at ${url.origin}`)

    try {
      while (!signal.aborted) {
        wakeup = new AbortController()
        const now = Date.now()
        if (now >= quotaDue) refreshQuota()
        if (now >= scanDue) {
          scanDue = now + 2000
          try {
            chats = await Promise.all((await scan()).map(chat => showPermission(chat, now)))
            lastScanError = ''
            const next = new Map(chats.map(chat => [chat.id, chatStatus(chat, now)]))
            const selected = chats.find(chat => chat.id === selectedId)
            const previous = selected && statuses.get(selected.id)
            const current = selected && next.get(selected.id)
            if (selected && previous && current && previous !== current && isAlert(current) && (!pendingAlert || pendingAlert.chatId)) {
              pendingAlert = { kind: current, chatId: selected.id }
            }
            statuses = next
          } catch (error) {
            const message = (error as Error).message
            if (message !== lastScanError) console.error(`Codex chat scan unavailable: ${message}`)
            lastScanError = message
          }
        }
        const selected = chats.find(chat => chat.id === selectedId) ?? chats[0]
        selectedId = selected?.id
        const snapshot = currentQuota(chats, quota)
        if (quotaOffset >= (snapshot?.rows.length ?? 0)) quotaOffset = 0
        if (pendingAlert?.chatId && (selected?.id !== pendingAlert.chatId || chatStatus(selected, now) !== pendingAlert.kind)) pendingAlert = undefined

        try {
          if (canDraw() && !signal.aborted) {
            if (animation && !logo && !logoFailed && now >= drawDue) {
              try {
                const path = await bar.upload(animation.bytes)
                logo = { path, width: animation.width, height: animation.height, still: animation.still }
              }
              catch (error) { console.error(`BUSY logo unavailable: ${(error as Error).message}`); logoFailed = true }
            }
            if (!canDraw() || signal.aborted) continue
            if (preferences.motion && !motion && !motionRequest && now >= motionRetryAt) {
              motionData ??= motionAnimation()
              motionRequest = bar.upload(motionData, 'particles').then(path => { motion = path; wake() }).catch(error => {
                motionRetryAt = Date.now() + 30_000
                console.error(`BUSY background unavailable: ${error.message}`)
              }).finally(() => { motionRequest = undefined })
            }
            const settings = currentPreferences()
            const view: Dashboard = { page: pages[pageIndex], focus, selected, chats: visibleChats(), quota: snapshot, quotaOffset, logo, motion, preferences: settings, menuIndex, testCue: alerts[testCueIndex], controlsOnline, now }
            let elements = render(view)
            const alert = pendingAlert && now - lastAlert >= 1200 ? pendingAlert : undefined
            const refresh = now >= drawDue
            if (refresh || (!waitingForBar && (alert || JSON.stringify(elements) !== lastFrame))) {
              const drawOptions = { refresh, blink: alert && (settings.lights || !alert.chatId) ? alertColors[alert.kind] : undefined }
              if (refresh) drawDue = now + redrawInterval
              try {
                waitingForBar = !await bar.draw(elements, drawOptions)
              } catch (error) {
                if (!elements.some(element => element.type === 'animation') || !String(error).includes('BUSY draw HTTP 400')) throw error
                logo = undefined
                logoFailed = true
                motion = undefined
                motionRetryAt = now + 30_000
                console.error(`BUSY cannot display the animations: ${(error as Error).message}`)
                elements = render({ ...view, logo: undefined, motion: undefined })
                waitingForBar = !await bar.draw(elements, drawOptions)
              }
              if (waitingForBar) drawDue = now + 3000
              lastFrame = JSON.stringify(elements)
              if (!waitingForBar && alert) {
                if (pendingAlert === alert) pendingAlert = undefined
                lastAlert = now
                if (settings.sound || !alert.chatId) playAlert(alert.kind, !alert.chatId)
              }
              if (lastError) console.log('BUSY Bar is reachable again')
              lastError = ''
            }
          } else {
            await bar.clear()
            lastFrame = ''
            pendingAlert = undefined
          }
        } catch (error) {
          const message = (error as Error).message
          if (message !== lastError) console.error(`BUSY Bar unavailable: ${message}`)
          lastError = message
          waitingForBar = true
          drawDue = Date.now() + 3000
        }
        const nextAlert = pendingAlert && !waitingForBar ? lastAlert + 1200 : Infinity
        const next = Math.min(scanDue, quotaDue, canDraw() ? Math.min(drawDue, nextAlert) : Infinity)
        await sleep(Math.max(0, next - Date.now()), undefined, { signal: AbortSignal.any([signal, wakeup.signal]) }).catch(() => undefined)
      }
    } finally {
      stop()
      await bar.clear().catch(() => undefined)
      await Promise.allSettled([input, quotaRequest, preferenceWrite, motionRequest, audioRequest])
    }
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Codex Companion could not start')
  process.exitCode = 1
})
