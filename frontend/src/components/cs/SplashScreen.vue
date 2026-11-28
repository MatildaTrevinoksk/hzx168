<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import ChatWatermark from '@/components/cs/ChatWatermark.vue'
import { initialOf, resolveMediaUrl } from '@/utils/chat'

const props = defineProps<{
  ready: boolean
  enabled: boolean
  title?: string
  watermark: string
  avatar?: string
  thumb?: string
}>()

const emit = defineEmits<{ done: [] }>()

const hiding = ref(false)
const gone = ref(false)
const progress = ref(8)
const label = ref('安全连接中…')
const startedAt = Date.now()
const MIN_MS = 3000

const titleText = computed(() => props.title?.trim() || props.watermark.trim() || '在线客服')
const mark = computed(() => initialOf(titleText.value) || '客')
const displayAvatar = computed(() => resolveMediaUrl(props.thumb || props.avatar || ''))
const avatarReady = ref(false)
watch(displayAvatar, () => { avatarReady.value = false })
const watermarkText = computed(() => props.watermark.trim() || titleText.value)
const showWatermarkTip = computed(() => watermarkText.value !== '在线客服')

const STEPS = [
  { at: 0, label: '安全连接中…' },
  { at: 900, label: '正在连接线路 1/1…' },
  { at: 1800, label: '正在核验信息…' },
]

let tick: number | undefined
let hideTimer: number | undefined

function tickProgress() {
  const elapsed = Date.now() - startedAt
  const target = props.ready ? 100 : Math.min(90, 8 + (elapsed / MIN_MS) * 82)
  progress.value = Math.max(progress.value, Math.round(target))
  if (props.ready) {
    label.value = '接入成功'
    return
  }
  let next = STEPS[0].label
  for (const step of STEPS) {
    if (elapsed >= step.at) next = step.label
  }
  label.value = next
}

function tryHide() {
  if (gone.value || hiding.value) return
  if (!props.enabled) {
    gone.value = true
    emit('done')
    return
  }
  const wait = Math.max(0, MIN_MS - (Date.now() - startedAt))
  if (!props.ready) return
  hideTimer = window.setTimeout(() => {
    progress.value = 100
    label.value = '接入成功'
    hiding.value = true
    window.setTimeout(() => {
      gone.value = true
      emit('done')
    }, 1150)
  }, wait)
}

tick = window.setInterval(tickProgress, 80)
watch(
  () => [props.ready, props.enabled] as const,
  () => {
    tickProgress()
    tryHide()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (tick) window.clearInterval(tick)
  if (hideTimer) window.clearTimeout(hideTimer)
})
</script>

<template>
  <div v-if="!gone" class="splash" :class="{ hiding }">
    <ChatWatermark :text="watermarkText" />
    <div class="wash" />
    <div class="shell">
      <div class="logo-row">
        <div class="logo-wrap">
          <div class="logo-mark">
            <span class="fallback">{{ mark }}</span>
            <img
              v-if="displayAvatar"
              :src="displayAvatar"
              alt=""
              :class="{ ready: avatarReady }"
              @load="avatarReady = true"
              @error="avatarReady = false"
            />
          </div>
        </div>
        <div class="secure" aria-hidden="true"><i></i>SECURE</div>
      </div>
      <div class="brand">{{ titleText }}</div>
      <div class="tagline">官方在线客服中心</div>
      <div class="tip">正在为您接入官方客服</div>
      <div class="sub">系统正在为您安全接入，请稍候，<br />即将为您转接专属客服</div>
      <div class="spinner" aria-hidden="true" />
      <div class="bar"><i :style="{ width: progress + '%' }"></i></div>
      <div class="bar-label">{{ label }}</div>
      <div v-if="showWatermarkTip" class="note">
        温馨提示：本页带有 <em>{{ watermarkText }}</em> 水印
      </div>
    </div>
  </div>
</template>

<style scoped>
.splash {
  --qs-primary: #0e8f82;
  --qs-primary-deep: #0b6e64;
  --qs-accent: #24d2b5;
  --qs-ink: #252b36;
  --qs-muted: #6f7783;
  position: fixed;
  inset: 0;
  z-index: 4000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: max(24px, env(safe-area-inset-top)) max(18px, env(safe-area-inset-right))
    max(24px, env(safe-area-inset-bottom)) max(18px, env(safe-area-inset-left));
  color: var(--qs-ink);
  background:
    radial-gradient(ellipse 78% 42% at 50% 0%, rgba(14, 143, 130, 0.1), transparent 72%),
    radial-gradient(circle at 12% 8%, rgba(14, 143, 130, 0.07), transparent 36%),
    radial-gradient(circle at 50% 52%, rgba(36, 210, 181, 0.06), transparent 34%),
    linear-gradient(180deg, #fff 0%, #f7fbfa 55%, #f4f8f7 100%);
  overflow: hidden;
  transition: opacity 1.15s ease 0.18s, visibility 0s linear 1.45s;
}

.splash.hiding {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  background: #fff;
}

.splash::before {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    linear-gradient(90deg, transparent 0%, rgba(14, 143, 130, 0.03) 50%, transparent 100%),
    repeating-linear-gradient(0deg, rgba(37, 43, 54, 0.016) 0 1px, transparent 1px 7px);
}

.splash::after {
  content: '';
  position: absolute;
  width: 420px;
  height: 420px;
  left: -160px;
  top: -80px;
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(circle, rgba(14, 143, 130, 0.06), transparent 68%);
  box-shadow: inset 0 0 0 1px rgba(14, 143, 130, 0.04);
}

.wash {
  position: absolute;
  inset: 0;
  background: #fff;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.28s ease;
}

.splash.hiding .wash {
  opacity: 1;
}

.shell {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: min(92vw, 420px);
  display: flex;
  flex-direction: column;
  align-items: center;
}

.logo-row {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 22px;
}

.secure {
  position: absolute;
  left: calc(100% + 10px);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: rgba(14, 143, 130, 0.45);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.16em;
  white-space: nowrap;
}

.secure i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #7af7e6;
  box-shadow: 0 0 10px #7af7e6;
}

.logo-wrap {
  position: relative;
  z-index: 1;
  width: clamp(88px, 25vw, 112px);
  height: clamp(88px, 25vw, 112px);
  border-radius: 999px;
  background: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 9px 28px rgba(11, 110, 100, 0.12);
  animation: pop 0.7s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.logo-wrap::before,
.logo-wrap::after {
  content: '';
  position: absolute;
  z-index: -1;
  pointer-events: none;
  border-radius: inherit;
}

.logo-wrap::before {
  inset: -13%;
  border: 1px solid rgba(14, 143, 130, 0.18);
  animation: orbit 4.8s linear infinite;
}

.logo-wrap::after {
  inset: -25%;
  border: 1px solid rgba(36, 210, 181, 0.18);
  animation: orbit-reverse 7s linear infinite;
}

.logo-mark {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 72%;
  height: 72%;
  overflow: hidden;
  border-radius: 18px;
  background: #fff;
  border: 1px solid rgba(14, 143, 130, 0.1);
}

.logo-mark img {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.logo-mark img.ready {
  opacity: 1;
}

.fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    linear-gradient(145deg, rgba(36, 210, 181, 0.16), rgba(14, 143, 130, 0.08)),
    #e8f7f4;
  color: var(--qs-primary);
  font-size: 28px;
  font-weight: 800;
}

.brand {
  width: min(92vw, 360px);
  margin: 0;
  color: var(--qs-ink);
  font-size: clamp(21px, 5.5vw, 28px);
  font-weight: 800;
  line-height: 1.35;
  letter-spacing: 0.08em;
  word-break: keep-all;
  animation: fade 0.8s 0.15s both;
}

.tagline {
  width: min(92vw, 350px);
  margin: 8px auto 0;
  color: var(--qs-muted);
  font-size: clamp(12px, 3.2vw, 14px);
  line-height: 1.7;
  letter-spacing: 0.12em;
  animation: fade 0.8s 0.25s both;
}

.tip {
  width: min(92vw, 330px);
  margin: clamp(22px, 6vw, 30px) auto 0;
  color: var(--qs-primary);
  font-size: clamp(14px, 3.8vw, 16px);
  font-weight: 700;
  line-height: 1.6;
  animation: fade 0.8s 0.35s both;
}

.sub {
  width: min(92vw, 330px);
  margin: 6px auto 0;
  color: var(--qs-muted);
  font-size: clamp(12px, 3.1vw, 13px);
  line-height: 1.65;
  animation: fade 0.8s 0.45s both;
}

.spinner {
  width: 22px;
  height: 22px;
  margin: 20px auto 0;
  border: 2px solid rgba(14, 143, 130, 0.16);
  border-top-color: var(--qs-primary);
  border-right-color: var(--qs-accent);
  border-radius: 50%;
  animation: spin 0.85s linear infinite;
}

.bar {
  position: relative;
  width: min(78vw, 300px);
  height: 4px;
  margin: 22px auto 0;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(14, 143, 130, 0.12);
}

.bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--qs-primary-deep), var(--qs-primary), var(--qs-accent));
  transition: width 0.45s ease;
}

.bar-label {
  margin-top: 12px;
  color: var(--qs-ink);
  font-size: 12px;
  letter-spacing: 0.04em;
  animation: fade 0.8s 0.5s both;
}

.note {
  width: min(92vw, 390px);
  margin: clamp(18px, 5vw, 26px) auto 0;
  color: rgba(37, 43, 54, 0.56);
  font-size: clamp(11px, 2.8vw, 12px);
  line-height: 1.6;
  letter-spacing: 0.04em;
  animation: fade 0.8s 0.6s both;
}

.note em {
  display: inline-block;
  font-style: normal;
  font-weight: 800;
  color: #0b5e6d;
  background: #fff;
  padding: 1px 8px;
  border-radius: 8px;
  margin: 0 2px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes orbit {
  to {
    transform: rotate(360deg);
  }
}

@keyframes orbit-reverse {
  to {
    transform: rotate(-360deg);
  }
}

@keyframes pop {
  from {
    transform: scale(0.72);
    opacity: 0;
  }
  to {
    transform: scale(1);
    opacity: 1;
  }
}

@keyframes fade {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 360px) {
  .logo-wrap {
    margin-bottom: 0;
  }

  .tip {
    margin-top: 18px;
  }

  .note {
    margin-top: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .splash,
  .logo-wrap,
  .brand,
  .tagline,
  .tip,
  .sub,
  .bar-label,
  .note,
  .spinner,
  .logo-wrap::before,
  .logo-wrap::after {
    animation: none;
    transition: none;
  }
}
</style>
