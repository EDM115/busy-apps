import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { AppServer } from './app-server.ts'
import { BusyBar, heldStart, startHoldDuration, startHoldHostLimit, type BarInput } from './busy.ts'
import { chatLabel, createChatPicker } from './chat-picker.ts'
import { readAccountQuota, type AccountQuota } from './codex.ts'
import { advanceControl, canSubmit, interruptSteps, moveSelection, notice, panelFor, requestSteps, scrollControl, settingsSteps, type ControlStep, type Intent } from './control.ts'
import { DesktopControl } from './desktop-control.ts'
import { defaultDevice, deviceOptions } from './device.ts'
import { dashboardStatus, groupStatus, needsAttention, pages, render, statusColors, type Dashboard } from './display.ts'
import { alertColors, alerts, alertSound, isAlert, type Alert } from './feedback.ts'
import { createFrontTransition } from './front-transition.ts'
import { createListViewport } from './list-viewport.ts'
import { readLogoInfo } from './logo.ts'
import { createMeterTransition, meterResetAnimation } from './meter-transition.ts'
import { motionAnimation } from './motion.ts'
import { createChatFollower, createToolPlayback, observedStatus } from './overview.ts'
import { planProgress } from './plan.ts'
import { showPermission } from './permission.ts'
import { defaultPreferences, displayPreferences, isPreference, nextOverviewDetail, pageMenu, preferenceChoices, readPreferences, writePreferences } from './preferences.ts'
import { createSessionScanner, type Chat, type ChatStatus } from './sessions.ts'
import { createStatusCue, statusPillAnimation, type StatusPill } from './status-pill.ts'
import type { QuotaSample } from './usage.ts'

const localLogo = new URL('../assets/logo.anim', import.meta.url)
const bundledLogo = new URL('../assets/codex-home-hero.anim', import.meta.url)

async function optionalLogo(path: URL): Promise<Buffer | undefined> {
  try { return await readFile(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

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
    device: { type: 'string' }, 'token-file': { type: 'string' }, 'wifi-control': { type: 'boolean' }, control: { type: 'string' }, logo: { type: 'string' }, sound: { type: 'boolean' }, preview: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) {
    console.log(`Codex Companion for BUSY Bar
  --device URL    BUSY Bar base URL, defaults to ${defaultDevice}
  --token-file PATH    Read the BUSY Bar Wi-Fi API password from a private file
  --wifi-control      Enable Codex actions over authenticated Wi-Fi on a trusted LAN
  --control TARGET     Use desktop, unix://, or a numeric loopback WebSocket
  --logo FILE     A BUSY .anim logo up to 16x16 pixels, defaults to the bundled animation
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
      console.table(chats.map(chat => ({ chat: chatLabel(chat), project: chat.project, client: chat.client, status: groupStatus(chat, now), agents: chat.agents?.length ?? 0, model: chat.model, effort: chat.effort, contextUsed: chat.context?.used, contextCapacity: chat.context?.capacity })))
      console.table(currentQuota(chats, quota)?.rows.map(row => ({ window: row.label, remaining: `${Math.floor(row.remaining)}%`, resets: row.resetsAt ? new Date(row.resetsAt * 1000).toLocaleString() : 'Unavailable' })) ?? [])
      return
    }

    const { url, token } = await deviceOptions(values.device, values['token-file'])
    if (values['wifi-control'] && !token) throw new Error('Wi-Fi controls require --token-file')
    const bar = new BusyBar(url, token)
    const logoBytes = values.logo === undefined ? await optionalLogo(localLogo) ?? await optionalLogo(bundledLogo) : await readFile(values.logo)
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
    const controlMode = !values.control ? 'none' : values.control === 'desktop' ? 'desktop' : 'shared'
    const sharedControl = controlMode === 'shared' && values.control ? new AppServer(values.control, codexHome, wake) : undefined
    const desktopControl = controlMode === 'desktop' ? new DesktopControl(codexHome, wake) : undefined
    const control = desktopControl ?? sharedControl
    const controlRun = control?.run(signal)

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
    let agentIndex = 0
    let agentId: string | undefined
    let planIndex = 0
    let observed: Chat[] = []
    let scanRequest: Promise<void> | undefined
    const follower = createChatFollower()
    const playback = createToolPlayback()
    let pageIndex = 0
    let overviewDetail: Dashboard['overviewDetail']
    let focus = false
    let quotaCandidate = 0
    let candidateId: string | undefined
    let menuIndex: number | undefined
    let localChoice: { labels: string[], index: number, confirm: (index: number) => void, direct?: boolean } | undefined
    let testCueIndex = 0
    let quotaOffset = 0
    let mode: number | undefined
    let controlsOnline = false
    let trustedTransport: 'usb' | 'wifi' | undefined
    let transportGeneration = 0
    let transportRequest: Promise<void> | undefined
    let logo: Dashboard['logo']
    let logoFailed = false
    let motion: string | undefined
    let motionData: Buffer | undefined
    let motionRequest: Promise<void> | undefined
    let motionRetryAt = 0
    let meterAnimation: string | undefined
    let meterRequest: Promise<void> | undefined
    let meterFailed = false
    let pill: { style: StatusPill, path: string } | undefined
    let pillRequest: Promise<void> | undefined
    let pillRetry: { style: StatusPill, at: number } | undefined
    let audioRequest: Promise<void> = Promise.resolve()
    let pendingAlert: { kind: Alert, chatId?: string } | undefined
    let waitingForBar = false
    let drawDue = 0
    let controlStep: ControlStep | undefined
    const controlParents: ControlStep[] = []
    let drawnStep: ControlStep | undefined
    let hold: { step: ControlStep, at: number, receivedAt: number } | undefined
    let submission: { step: Extract<ControlStep, { kind: 'review' }>, receivedAt: number } | undefined
    let controlRequest: Promise<void> | undefined
    const frontTransition = createFrontTransition()
    const chatPicker = createChatPicker()
    const statusCue = createStatusCue()
    const listViewport = createListViewport()
    const meterTransition = createMeterTransition()
    const canDraw = () => mode === undefined || mode === 3
    const canControl = () => Boolean(control?.connected && controlsOnline && trustedTransport && mode === 3 && !waitingForBar)
    const cycle = (index: number, delta: number, length: number) => ((index + delta) % length + length) % length
    const visibleChats = () => preferences.order === 'Name' ? chats.toSorted((a, b) => chatLabel(a).localeCompare(chatLabel(b), 'en')) : chats
    const selectedChat = () => chats.find(chat => chat.id === selectedId)
    const menuFor = (page: typeof pages[number]) => pageMenu(page, currentPreferences(), alerts[testCueIndex], controlMode)

    function openPicker(page: typeof pages[number]) {
      if (page === 'Plan') {
        const plan = selectedChat()?.plan ?? []
        planIndex = planProgress(plan).index
        focus = plan.length > 0
        return focus
      }
      focus = page === 'Chats' ? chatPicker.begin(chats, selectedChat()) : page === 'Agents' ? Boolean(selectedChat()?.agents?.length) : Boolean(currentQuota(chats, quota)?.rows.length)
      quotaCandidate = quotaOffset
      candidateId = selectedChat()?.agents?.[agentIndex]?.id
      return focus
    }

    function finishPicker(page: typeof pages[number], confirm: boolean) {
      if (page === 'Chats') {
        if (!confirm) focus = chatPicker.back()
        else {
          const chosen = chatPicker.choose(visibleChats(), selectedChat())
          if (chosen) { selectChat(chosen); follower.pin(Date.now()); focus = false }
        }
        return
      }
      if (confirm && page === 'Usage' && quotaCandidate < (currentQuota(chats, quota)?.rows.length ?? 0)) quotaOffset = quotaCandidate
      if (confirm && page === 'Agents') agentId = candidateId
      focus = false
    }

    function selectChat(id?: string) {
      if (id === selectedId) return
      selectedId = id
      overviewDetail = undefined
      agentIndex = 0
      agentId = undefined
      candidateId = undefined
      controlStep = undefined
      controlParents.length = 0
      hold = undefined
      control?.select(id)
    }

    function openControl(action: 'requests' | 'interrupt' | 'model' | 'effort' | 'serviceTier') {
      const selected = selectedChat()
      const live = control?.get(selected?.id)
      const scope = selected ? `${chatLabel(selected)} #${selected.id.slice(-6)}` : 'No chat selected'
      if (!live || !canControl()) {
        const detail = !control?.connected ? (controlMode === 'desktop' ? 'Launch with BUSY bridge' : 'Connect shared Codex') : !live ? 'Select an attached chat' : !trustedTransport ? 'Use USB or trusted Wi-Fi' : mode !== 3 ? 'Switch out, then to APPS' : 'Return to the dashboard'
        controlStep = notice('Codex control', scope, detail)
        return
      }
      if (action === 'requests') controlStep = requestSteps(live, scope, Date.now())
      else {
        const shared = sharedControl?.get(selected?.id)
        if (shared) controlStep = action === 'interrupt' ? interruptSteps(shared, scope) : settingsSteps(action, shared, scope)
      }
    }

    function currentIntent(intent: Intent) {
      const id = intent.kind === 'reply' ? intent.request.threadId : intent.id
      const live = control?.get(id)
      if (!live || live.id !== selectedId) return false
      if (intent.kind === 'reply') return intent.request.expiresAt > Date.now() && live.requests.includes(intent.request)
      const shared = sharedControl?.get(id)
      return intent.kind === 'update' ? shared?.settings === intent.expected : shared?.turnId === intent.turnId
    }

    async function sendIntent(intent: Intent) {
      if (!control || !canControl() || !currentIntent(intent)) throw new Error('The chat or request changed')
      if (intent.kind === 'reply') await control.reply(intent.request, intent.result)
      else if (sharedControl) {
        if (intent.kind === 'update') await sharedControl.update(intent.id, intent.expected, intent.patch)
        else await sharedControl.interrupt(intent.id, intent.turnId)
      }
    }

    function activateMenu(page: typeof pages[number], index: number, direct = false) {
      const current = currentPreferences()
      const { action } = menuFor(page)[index]
      if (isPreference(action)) {
        const choices = preferenceChoices(action === 'sound' ? current : preferences, action)
        localChoice = {
          labels: choices.map(choice => choice.label), index: choices.findIndex(choice => choice.selected), direct,
          confirm: choice => {
            preferences = choices[choice].preferences
            if (action === 'overview' || action === 'startAction') overviewDetail = undefined
            if (action === 'sound') soundOverride = undefined
            const snapshot = preferences
            preferenceWrite = preferenceWrite.then(() => writePreferences(preferencePath, snapshot)).catch(error => console.error(`BUSY settings were not saved: ${error.message}`))
          },
        }
      } else if (action === 'refreshQuota') {
        refreshQuota()
        menuIndex = undefined
      } else if (action === 'chooseQuota' || action === 'chooseChat' || action === 'chooseAgent' || action === 'browsePlan') {
        openPicker(page)
      } else if (action === 'nextWaiting') {
        const ordered = visibleChats()
        const index = ordered.findIndex(chat => chat.id === selectedId)
        const next = [...ordered.slice(index + 1), ...ordered.slice(0, index + 1)].find(chat => needsAttention(groupStatus(chat, Date.now())))
        if (next) selectChat(next.id)
        menuIndex = undefined
      } else if (action === 'chooseCue') {
        localChoice = { labels: [...alerts], index: testCueIndex, confirm: choice => { testCueIndex = choice } }
      } else if (action === 'playCue') pendingAlert = { kind: alerts[testCueIndex] }
      else openControl(action)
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
        if (mode === event.position) return
        mode = event.position
        overviewDetail = undefined
        focus = false
        chatPicker.reset()
        menuIndex = undefined
        localChoice = undefined
        controlStep = undefined
        controlParents.length = 0
        hold = undefined
        submission = undefined
        drawDue = 0
        wake()
        return
      }
      if (!canDraw()) return
      const page = pages[pageIndex]
      if (event.type !== 'start') hold = undefined
      if (event.type === 'start' && event.edge === 'press') {
        hold = controlStep && controlStep === drawnStep && canSubmit(controlStep) && canControl()
          ? { step: controlStep, at: event.at, receivedAt: performance.now() } : undefined
        if (hold) wake()
        return
      }
      if (controlStep) {
        if (controlRequest) return
        if (event.type === 'button' && event.key === 'back') {
          controlStep = controlStep.kind === 'review' && controlStep.page > 0 ? scrollControl(controlStep, -1) : controlParents.pop()
        } else if (event.type === 'wheel') controlStep = scrollControl(controlStep, event.delta)
        else if (controlStep === drawnStep) {
          if (controlStep.kind === 'review' && canSubmit(controlStep)) {
            const release = event.type === 'start' ? { at: event.at, receivedAt: performance.now() } : undefined
            if (release && hold?.step === controlStep && heldStart(hold, release) && canControl()) submission = { step: controlStep, receivedAt: release.receivedAt }
          } else if (controlStep.kind === 'notice' || (controlStep.kind === 'choose' && controlStep.choices[controlStep.index].unchanged)) controlStep = controlParents.pop()
          else {
            const next = advanceControl(controlStep)
            if (controlStep.kind === 'choose' && next !== controlStep) controlParents.push(controlStep)
            controlStep = next
          }
        }
        hold = undefined
        wake()
        return
      }
      if (localChoice) {
        if (event.type === 'wheel') localChoice.index = moveSelection(localChoice.index, event.delta, localChoice.labels.length)
        else {
          if (event.type === 'start' || event.key === 'ok') localChoice.confirm(localChoice.index)
          if (localChoice.direct) menuIndex = undefined
          localChoice = undefined
        }
      } else if (!focus && menuIndex !== undefined) {
        if (event.type === 'wheel') menuIndex = moveSelection(menuIndex, event.delta, menuFor(page).length)
        else if (event.type === 'start' || event.key === 'ok') activateMenu(page, menuIndex)
        else menuIndex = undefined
      } else if (event.type === 'wheel') {
        if (focus && page === 'Chats') {
          chatPicker.move(visibleChats(), event.delta)
        } else if (focus && page === 'Plan') {
          planIndex = moveSelection(planIndex, event.delta, selectedChat()?.plan?.length ?? 0)
        } else if (focus && page === 'Usage') {
          const length = currentQuota(chats, quota)?.rows.length ?? 0
          if (length) quotaCandidate = moveSelection(quotaCandidate, event.delta, length)
        } else if (focus && page === 'Agents') {
          const agents = selectedChat()?.agents ?? []
          const index = Math.max(0, agents.findIndex(agent => agent.id === candidateId))
          if (agents.length) candidateId = agents[moveSelection(index, event.delta, agents.length)].id
        } else {
          overviewDetail = undefined
          pageIndex = cycle(pageIndex, event.delta, pages.length)
        }
      } else if (event.type === 'start') {
        const chat = selectedChat()
        if (focus) finishPicker(page, true)
        else if (page === 'Overview' && canControl() && control?.get(selectedId)?.requests.some(request => request.expiresAt > Date.now())) openControl('requests')
        else if (page === 'Overview' && preferences.startAction === 'Cycle details' && chat && !needsAttention(groupStatus(chat, Date.now()))) {
          const current = overviewDetail ?? preferences.overview
          overviewDetail = nextOverviewDetail(current)
        } else if (!(page === 'Chats' || page === 'Agents' || page === 'Usage' || page === 'Plan') || !openPicker(page)) {
          menuIndex = 0
          if (page === 'Context') activateMenu(page, menuIndex, true)
        }
      } else if (event.key === 'ok') {
        if (focus) finishPicker(page, true)
        else menuIndex = 0
      } else if (event.key === 'back') {
        if (focus) finishPicker(page, false)
        else { overviewDetail = undefined; pageIndex = 0 }
      }
      wake()
    }

    const input = bar.listen(signal, receive, online => {
      controlsOnline = online
      const generation = ++transportGeneration
      trustedTransport = undefined
      hold = undefined
      submission = undefined
      controlStep = undefined
      controlParents.length = 0
      menuIndex = undefined
      overviewDetail = undefined
      localChoice = undefined
      focus = false
      chatPicker.reset()
      listViewport.reset()
      statusCue.reset()
      if (online) {
        mode = undefined
        if (control) transportRequest = bar.controlTransport(values['wifi-control'] === true).then(value => {
          if (transportGeneration === generation && controlsOnline) { trustedTransport = value; wake() }
        }).catch(() => undefined)
        bar.forgetAssets()
        bar.invalidateDraw()
        frontTransition.reset()
        meterTransition.reset()
        logo = undefined
        logoFailed = false
        motion = undefined
        motionRetryAt = 0
        meterAnimation = undefined
        meterFailed = false
        pill = undefined
        pillRetry = undefined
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
        let nextHold = Infinity
        let nextTransition = Infinity
        const now = Date.now()
        if (now >= quotaDue) refreshQuota()
        if (now >= scanDue && !scanRequest) {
          scanDue = Infinity
          scanRequest = scan().then(async found => {
            observed = await Promise.all(found.map(chat => showPermission(chat, Date.now())))
            lastScanError = ''
          }).catch(error => {
            const message = (error as Error).message
            if (message !== lastScanError) console.error(`Codex chat scan unavailable: ${message}`)
            lastScanError = message
          }).finally(() => {
            scanRequest = undefined
            scanDue = Date.now() + 450
            wake()
          })
          if (!observed.length) await scanRequest
        }
        const attention = desktopControl?.attention(now) ?? new Map<string, 'Approval' | 'Question'>()
        for (const request of control?.get(selectedId)?.requests ?? []) {
          if (request.expiresAt > now && attention.get(request.threadId) !== 'Approval') attention.set(request.threadId, request.method === 'item/tool/requestUserInput' ? 'Question' : 'Approval')
        }
        chats = observed.map(chat => {
          const live = chat.id === selectedId ? desktopControl ?? sharedControl?.get(selectedId) : undefined
          const status = observedStatus(chat, now, attention)
          return { ...chat, status, heading: live?.heading ?? chat.heading, plan: live?.plan ?? chat.plan, activityAt: attention.has(chat.id) ? now : chat.activityAt }
        })
        const auto = pageIndex === 0 && !focus && menuIndex === undefined && !controlStep && !controlRequest && !hold && !submission && !waitingForBar && canDraw()
        const selected = follower.update(chats, selectedId, now, preferences.follow, attention, auto)
        selectChat(selected?.id)
        playback.observe(chats, selectedId, now)
        const nextStatuses = new Map(chats.map(chat => [chat.id, groupStatus(chat, now)]))
        const changed = chats.find(chat => {
          const status = nextStatuses.get(chat.id)!
          const prior = statuses.get(chat.id)
          return status !== prior && (needsAttention(status) || (chat.id === selectedId && !!prior && isAlert(status)))
        })
        const kind = changed && nextStatuses.get(changed.id)
        if (changed && kind && isAlert(kind) && (!pendingAlert || pendingAlert.chatId)) pendingAlert = { kind, chatId: changed.id }
        statuses = nextStatuses
        const viewingAgent = focus && pages[pageIndex] === 'Agents' ? candidateId : agentId
        agentIndex = Math.max(0, selected?.agents?.findIndex(agent => agent.id === viewingAgent) ?? 0)
        if (focus && pages[pageIndex] === 'Plan' && !selected?.plan?.length) focus = false
        const live = control?.get(selectedId)
        const requests = live?.requests.filter(request => request.expiresAt > now) ?? []
        const snapshot = currentQuota(chats, quota)
        if (quotaOffset >= (snapshot?.rows.length ?? 0)) quotaOffset = 0
        if (pendingAlert?.chatId) {
          const alertChat = chats.find(chat => chat.id === pendingAlert?.chatId)
          if (!alertChat || groupStatus(alertChat, now) !== pendingAlert.kind) pendingAlert = undefined
        }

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
            const saved = currentPreferences()
            const settings = displayPreferences(saved)
            if (settings.motion && !motion && !motionRequest && now >= motionRetryAt) {
              motionData ??= motionAnimation()
              motionRequest = bar.upload(motionData, 'particles').then(path => { motion = path; wake() }).catch(error => {
                motionRetryAt = Date.now() + 30_000
                console.error(`BUSY background unavailable: ${error.message}`)
              }).finally(() => { motionRequest = undefined })
            }
            const wantedPill = settings.statusPill !== 'Off' || settings.endedSweep ? settings.statusPill : undefined
            if (wantedPill !== undefined && pill?.style !== wantedPill && !pillRequest && (pillRetry?.style !== wantedPill || now >= pillRetry.at)) {
              const generation = transportGeneration
              pillRequest = bar.upload(statusPillAnimation(wantedPill), 'status-pill').then(path => {
                if (generation === transportGeneration) pill = { style: wantedPill, path }
              }).catch(error => {
                if (generation !== transportGeneration) return
                pillRetry = { style: wantedPill, at: Date.now() + 30_000 }
                console.error(`BUSY status pill unavailable: ${error.message}`)
              }).finally(() => { pillRequest = undefined; wake() })
            }
            if (settings.animateMeters && !meterAnimation && !meterRequest && !meterFailed && !pillRequest && !motionRequest) {
              const generation = transportGeneration
              meterRequest = bar.upload(meterResetAnimation(), 'meters').then(path => {
                if (generation === transportGeneration) meterAnimation = path
              }).catch(error => {
                if (generation !== transportGeneration) return
                meterFailed = true
                console.error(`BUSY meter animation unavailable, using host timing: ${error.message}`)
              }).finally(() => { meterRequest = undefined })
            }
            if (controlStep?.kind === 'review' && !currentIntent(controlStep.intent)) {
              controlStep = notice('Codex control', controlStep.scope, 'Request or chat changed')
              controlParents.length = 0
              hold = undefined
            } else if (controlStep?.kind === 'choose' && (!live || !canControl() || controlStep.settings && controlStep.settings !== sharedControl?.get(selectedId)?.settings)) {
              const detail = live && canControl() ? 'Settings changed' : 'Connection changed'
              controlStep = notice('Codex control', controlStep.scope, detail)
              controlParents.length = 0
              hold = undefined
            }
            const step = controlStep
            const heldFor = hold && hold.step === step && canControl() ? performance.now() - hold.receivedAt : undefined
            const holdFeedback = heldFor === undefined ? undefined : heldFor >= startHoldHostLimit ? 'expired' : Math.min(1, heldFor / startHoldDuration)
            if (heldFor !== undefined && heldFor < startHoldHostLimit) {
              const nextChange = heldFor < startHoldDuration ? Math.min(80, startHoldDuration - heldFor) : startHoldHostLimit - heldFor
              nextHold = Date.now() + Math.ceil(nextChange)
            }
            const liveAttention = requests.some(item => item.method !== 'item/tool/requestUserInput') ? 'Approval' : requests.length ? 'Question' : undefined
            const page = pages[pageIndex]
            const setting = step?.kind === 'choose' && step.settings ? step : undefined
            const menuEdit = setting ? { value: setting.choices[setting.index].label, previous: setting.index > 0, next: setting.index < setting.choices.length - 1 }
              : localChoice ? { value: localChoice.labels[localChoice.index], previous: localChoice.index > 0, next: localChoice.index < localChoice.labels.length - 1 } : undefined
            const ordered = visibleChats()
            const liveTool = playback.update(selected, desktopControl?.activeTool, now, auto && !liveAttention, desktopControl?.takeStartedTools())
            const view: Dashboard = {
              page, focus, selected, overviewDetail, planIndex, chatPicker: focus && page === 'Chats' ? chatPicker.view(ordered) : undefined, chats: ordered,
              quota: snapshot, quotaOffset: focus && page === 'Usage' ? quotaCandidate : quotaOffset, logo, motion, meterAnimation, preferences: saved,
              pill: wantedPill !== undefined && pill?.style === wantedPill ? pill.path : undefined,
              menuIndex: focus ? undefined : menuIndex, menuEdit, agentIndex,
              testCue: alerts[testCueIndex], controlsOnline, controlMode, control: step && !setting ? panelFor(step, holdFeedback) : undefined,
              liveRequests: canControl() ? requests.length : 0, liveAttention, liveTool, liveSettings: sharedControl?.get(selectedId)?.settings, now,
            }
            const paintAt = Date.now()
            const status = dashboardStatus(view)
            const passive = !focus && menuIndex === undefined && !step
            const animationScope = passive ? `${page}:${selected?.id ?? ''}:${overviewDetail ?? ''}` : undefined
            const cue = statusCue.update(selected?.id, status, paintAt, Boolean(view.pill && passive && page === 'Overview' && !waitingForBar), settings)
            view.statusCue = cue?.section
            view.codeStart = statusCue.codeStart
            const list = listViewport.update(paintAt, resolve => meterTransition.update(view, paintAt, resolve))
            const meters = list.result
            const animated = frontTransition.update(meters.elements, animationScope, paintAt, page === 'Overview' ? settings.statusEffect : null, statusColors[status])
            if (frontTransition.subtitleSettledAt && liveTool && (overviewDetail ?? preferences.overview) === 'Activity') playback.settling(frontTransition.subtitleSettledAt)
            let elements = animated.elements
            nextTransition = Math.min(meters.nextAt, animated.nextAt, list.nextAt, cue?.until ?? Infinity)
            if (submission) {
              const { step: confirmed, receivedAt } = submission
              submission = undefined
              if (!controlRequest && confirmed === step && confirmed === drawnStep && canControl() && currentIntent(confirmed.intent) && performance.now() - receivedAt < 5000) {
                waitingForBar = !await bar.draw(elements, { force: true })
                // Recheck the visible review, connection, and owning thread after the device confirms the draw
                if (!signal.aborted && confirmed === controlStep && canControl() && currentIntent(confirmed.intent) && performance.now() - receivedAt < 5000) {
                  controlStep = notice('Codex control', confirmed.scope, 'Sending to Codex')
                  controlParents.length = 0
                  const sending = controlStep
                  controlRequest = sendIntent(confirmed.intent).then(() => {
                    if (controlStep !== sending) return
                    const message = confirmed.intent.kind === 'update' ? 'Saved for later turns' : confirmed.intent.kind === 'interrupt' ? 'Interrupt requested' : 'Response sent'
                    const acknowledged = controlStep = notice('Codex control', confirmed.scope, message)
                    if (confirmed.intent.kind === 'reply') {
                      setTimeout(() => {
                        if (signal.aborted || controlStep !== acknowledged) return
                        controlStep = undefined
                        menuIndex = undefined
                        pageIndex = 0
                        wake()
                      }, 1200).unref()
                    }
                  }).catch(() => {
                    if (controlStep === sending) controlStep = notice('Codex control', confirmed.scope, 'Check in Codex')
                  }).finally(() => { controlRequest = undefined; wake() })
                  drawDue = 0
                  continue
                }
              }
            }
            const alert = pendingAlert && now - lastAlert >= 1200 ? pendingAlert : undefined
            const refresh = Date.now() >= drawDue
            if (refresh || (!waitingForBar && (alert || step !== drawnStep || JSON.stringify(elements) !== lastFrame))) {
              const drawOptions = { blink: alert && (settings.lights || !alert.chatId) ? alertColors[alert.kind] : undefined }
              try {
                waitingForBar = !await bar.draw(elements, drawOptions)
              } catch (error) {
                if (!elements.some(element => element.type === 'animation') || !String(error).includes('BUSY draw HTTP 400')) throw error
                if (meterAnimation && elements.some(element => element.type === 'animation' && element.path === meterAnimation)) {
                  meterFailed = true
                  meterAnimation = undefined
                  console.error('BUSY cannot play the meter animation, using host timing')
                  continue
                }
                logo = undefined
                logoFailed = true
                motion = undefined
                motionRetryAt = now + 30_000
                pill = undefined
                if (wantedPill !== undefined) pillRetry = { style: wantedPill, at: now + 30_000 }
                console.error(`BUSY cannot display the animations: ${(error as Error).message}`)
                frontTransition.reset()
                statusCue.reset()
                meterTransition.reset()
                elements = render({ ...view, logo: undefined, motion: undefined, pill: undefined })
                waitingForBar = !await bar.draw(elements, drawOptions)
              }
              drawDue = waitingForBar ? Date.now() + 3000 : bar.nextDrawAt
              drawnStep = waitingForBar ? undefined : step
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
            frontTransition.reset()
            statusCue.reset()
            listViewport.reset()
            meterTransition.reset()
            lastFrame = ''
            pendingAlert = undefined
            drawnStep = undefined
          }
        } catch (error) {
          const message = (error as Error).message
          if (message !== lastError) console.error(`BUSY Bar unavailable: ${message}`)
          lastError = message
          waitingForBar = true
          frontTransition.reset()
          statusCue.reset()
          meterTransition.reset()
          drawnStep = undefined
          hold = undefined
          drawDue = Date.now() + 3000
        }
        const nextAlert = pendingAlert && !waitingForBar ? lastAlert + 1200 : Infinity
        const next = Math.min(scanDue, quotaDue, canDraw() ? Math.min(drawDue, nextAlert, nextHold, nextTransition) : Infinity)
        await sleep(Math.max(0, next - Date.now()), undefined, { signal: AbortSignal.any([signal, wakeup.signal]) }).catch(() => undefined)
      }
    } finally {
      stop()
      await bar.clear().catch(() => undefined)
      await Promise.allSettled([input, scanRequest, quotaRequest, preferenceWrite, motionRequest, meterRequest, pillRequest, audioRequest, controlRun, transportRequest, controlRequest])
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
