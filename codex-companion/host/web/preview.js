const status = document.getElementById('status')
const panels = new Map()
for (const name of ['front', 'back']) {
  const canvas = document.getElementById(name)
  const context = canvas.getContext('2d', { alpha: false })
  panels.set(name, { context, image: context.createImageData(canvas.width, canvas.height) })
}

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
