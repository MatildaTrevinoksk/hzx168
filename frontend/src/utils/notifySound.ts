const NOTIFY_SOUND_KEY = 'hzx-notify-sound'

export function isNotifySoundEnabled() {
  return localStorage.getItem(NOTIFY_SOUND_KEY) !== '0'
}

export function setNotifySoundEnabled(on: boolean) {
  localStorage.setItem(NOTIFY_SOUND_KEY, on ? '1' : '0')
  if (on) unlockNotifySound()
}

let context: AudioContext | null = null
let wavUrl = ''
let player: HTMLAudioElement | null = null
let armed = false

function getContext() {
  const Ctor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!context) context = new Ctor()
  return context
}

function buildWavUrl() {
  if (wavUrl) return wavUrl
  const sampleRate = 22050
  const duration = 0.42
  const total = Math.floor(sampleRate * duration)
  const pcm = new Int16Array(total)
  for (let i = 0; i < total; i++) {
    const t = i / sampleRate
    const first = t < 0.18
    const local = first ? t : t - 0.18
    const freq = first ? 1046 : 1568
    const attack = Math.min(1, local / 0.012)
    const release = Math.max(0, 1 - local / (first ? 0.18 : 0.24))
    const sample = Math.sin(2 * Math.PI * freq * t) * attack * release * 0.78
    pcm[i] = Math.max(-32767, Math.min(32767, sample * 32767))
  }
  const bytes = pcm.byteLength
  const buffer = new ArrayBuffer(44 + bytes)
  const view = new DataView(buffer)
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + bytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, bytes, true)
  new Uint8Array(buffer, 44).set(new Uint8Array(pcm.buffer))
  wavUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }))
  return wavUrl
}

export function unlockNotifySound() {
  const ctx = getContext()
  if (ctx && ctx.state === 'suspended') void ctx.resume()
  const probe = new Audio(buildWavUrl())
  probe.muted = true
  void probe.play().then(() => {
    probe.pause()
  }).catch(() => {})
}

export function armNotifySound() {
  if (armed || typeof window === 'undefined') return
  armed = true
  const arm = () => unlockNotifySound()
  window.addEventListener('pointerdown', arm)
  window.addEventListener('keydown', arm)
  window.addEventListener('touchstart', arm, { passive: true })
  unlockNotifySound()
}

export function playNotifySound() {
  if (!isNotifySoundEnabled()) return
  armNotifySound()
  const ctx = getContext()
  if (ctx && ctx.state === 'suspended') void ctx.resume()
  try {
    if (!player) {
      player = new Audio(buildWavUrl())
      player.preload = 'auto'
      player.volume = 0.9
    }
    player.pause()
    player.currentTime = 0
    player.volume = 0.9
    const result = player.play()
    if (result) void result.catch(() => playFallback(ctx))
  } catch {
    playFallback(ctx)
  }
}

function playFallback(ctx: AudioContext | null) {
  if (!ctx) return
  const start = () => {
    try {
      const now = ctx.currentTime
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(1046, now)
      osc.frequency.setValueAtTime(1568, now + 0.16)
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.exponentialRampToValueAtTime(0.28, now + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.16, now + 0.15)
      gain.gain.exponentialRampToValueAtTime(0.28, now + 0.18)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now)
      osc.stop(now + 0.42)
    } catch {
      // ignore
    }
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().then(start)
    return
  }
  start()
}
