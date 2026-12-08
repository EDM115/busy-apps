const status = document.getElementById('status')
const panels = new Map()
for (const name of ['front', 'back']) {
  const canvas = document.getElementById(name)
  const context = canvas.getContext('2d', { alpha: false })
  panels.set(name, { context, image: context.createImageData(canvas.width, canvas.height) })
}

const frontPanel = panels.get('front')
const frontPixels = frontPanel.context.canvas
const frontLEDs = document.getElementById('front-leds')
const ledContext = frontLEDs.getContext('2d')
const ledSource = document.createElement('canvas')
ledSource.width = frontPixels.width
ledSource.height = frontPixels.height
const ledSourceContext = ledSource.getContext('2d')
const ledImage = ledSourceContext.createImageData(ledSource.width, ledSource.height)
const ledIntensity = Uint8ClampedArray.from({ length: 256 }, (_, value) => 255 * (value / 255) ** 0.78)
const ledMask = document.createElement('canvas')
ledMask.width = frontLEDs.width
ledMask.height = frontLEDs.height
const maskContext = ledMask.getContext('2d')
const pitch = frontLEDs.width / frontPixels.width
const cell = document.createElement('canvas')
cell.width = cell.height = pitch
const cellContext = cell.getContext('2d')
const half = pitch / 2
const ledInset = 1.025
const glow = cellContext.createRadialGradient(half, half, 1, half, half, pitch * .66)
glow.addColorStop(0, '#fffa')
glow.addColorStop(.65, '#fff6')
glow.addColorStop(1, '#fff0')
cellContext.fillStyle = glow
cellContext.fillRect(0, 0, pitch, pitch)
cellContext.fillStyle = '#fff'
cellContext.beginPath()
cellContext.roundRect(ledInset, ledInset, pitch - 2 * ledInset, pitch - 2 * ledInset, 1.6)
cellContext.fill()
for (let y = 0; y < ledMask.height; y += pitch) {
  for (let x = 0; x < ledMask.width; x += pitch) maskContext.drawImage(cell, x, y)
}

function paintLEDs() {
  const source = frontPanel.image.data
  const pixels = ledImage.data
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = ledIntensity[source[i]]
    pixels[i + 1] = ledIntensity[source[i + 1]]
    pixels[i + 2] = ledIntensity[source[i + 2]]
    pixels[i + 3] = source[i + 3]
  }
  ledSourceContext.putImageData(ledImage, 0, 0)
  ledContext.imageSmoothingEnabled = false
  ledContext.globalCompositeOperation = 'copy'
  ledContext.drawImage(ledSource, 0, 0, frontLEDs.width, frontLEDs.height)
  ledContext.globalCompositeOperation = 'destination-in'
  ledContext.drawImage(ledMask, 0, 0)
}

const viewPicker = document.getElementById('front-view')
function updateFrontView() {
  const ledView = viewPicker.querySelector(':checked')?.value === 'leds'
  frontPixels.hidden = ledView
  frontLEDs.hidden = !ledView
  if (ledView) paintLEDs()
}
viewPicker.addEventListener('change', updateFrontView)
updateFrontView()

const pending = new Map()
const frameInterval = 1000 / 60
let nextPaint = 0
let scheduled
let stream
let connected = false
const received = new Set()

function showStatus() {
  const live = connected && received.size === panels.size
  status.toggleAttribute('data-live', live)
  status.textContent = live ? 'Live' : connected ? 'Waiting for screen frames' : 'Connecting to the Bar'
}

function paint(timestamp) {
  scheduled = undefined
  if (timestamp + 1 < nextPaint) {
    scheduled = requestAnimationFrame(paint)
    return
  }
  nextPaint = timestamp + frameInterval
  for (const [screen, frame] of pending) {
    const { context, image } = panels.get(screen)
    const bytes = atob(frame.pixels)
    const pixels = image.data
    for (let i = 0, j = 0; j < pixels.length; i++, j += 4) {
      if (frame.format === 'bgr') {
        pixels[j] = bytes.charCodeAt(3 * i + 2)
        pixels[j + 1] = bytes.charCodeAt(3 * i + 1)
        pixels[j + 2] = bytes.charCodeAt(3 * i)
      } else {
        const gray = frame.format === 'gray8' ? bytes.charCodeAt(i) : ((bytes.charCodeAt(i >> 1) >> ((i & 1) * 4)) & 15) * 17
        pixels[j] = pixels[j + 1] = pixels[j + 2] = gray
      }
      pixels[j + 3] = 255
    }
    context.putImageData(image, 0, 0)
    if (screen === 'front' && !frontLEDs.hidden) paintLEDs()
  }
  pending.clear()
}

function disconnect() {
  stream?.close()
  stream = undefined
  if (scheduled !== undefined) cancelAnimationFrame(scheduled)
  scheduled = undefined
  nextPaint = 0
  pending.clear()
  received.clear()
  connected = false
}

function updateVisibility() {
  if (document.hidden) return disconnect()
  if (stream) return
  showStatus()
  stream = new EventSource('/frames')
  stream.addEventListener('device', event => {
    connected = event.data === 'online'
    if (!connected) received.clear()
    showStatus()
  })
  stream.addEventListener('error', () => {
    connected = false
    received.clear()
    showStatus()
  })
  stream.addEventListener('frame', event => {
    const frame = JSON.parse(event.data)
    if (!panels.has(frame.screen)) return
    pending.set(frame.screen, frame)
    if (!received.has(frame.screen)) {
      received.add(frame.screen)
      showStatus()
    }
    if (scheduled === undefined) scheduled = requestAnimationFrame(paint)
  })
}

document.addEventListener('visibilitychange', updateVisibility)
window.addEventListener('pagehide', disconnect)
window.addEventListener('pageshow', updateVisibility)
updateVisibility()
