<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import * as csApi from '@/api/cs'
import ChatWatermark from '@/components/cs/ChatWatermark.vue'
import SplashScreen from '@/components/cs/SplashScreen.vue'
import CsAvatar from '@/components/cs/CsAvatar.vue'
import OfflineReserveCard from '@/components/cs/OfflineReserveCard.vue'
import Composer from '@/components/chat/Composer.vue'
import MessageBubble from '@/components/chat/MessageBubble.vue'
import VoiceCallOverlay from '@/components/chat/VoiceCallOverlay.vue'
import { useChatSocket } from '@/composables/useChatSocket'
import { useVoiceCall } from '@/composables/useVoiceCall'
import { isCustomChatHost, visitorTokenKey } from '@/config'
import type { ReservedContact } from '@/api/cs'
import type { ChannelProfile, ChatMessage, MessageType } from '@/types'
import { fileMessageContent, formatClock, welcomePair } from '@/utils/chat'
import { armNotifySound, playNotifySound } from '@/utils/notifySound'

const route = useRoute()
const slug = computed(() => String(route.params.slug || ''))
const hostMode = computed(() => route.meta.hostChat === true || (!slug.value && isCustomChatHost()))
const expiredPath = computed(() => Boolean(slug.value) && isCustomChatHost())
const resolvedSlug = ref('')
const channelKey = computed(() => (hostMode.value ? window.location.hostname : slug.value))

function apiSlug() {
  return resolvedSlug.value || slug.value
}

const loading = ref(true)
const missing = ref(false)
const missingMessage = ref('该客服不存在或已停用，请确认对话链接后重试。')
const profile = ref<ChannelProfile | null>(null)
const token = ref('')
const conversationId = ref<number | null>(null)
const messages = ref<ChatMessage[]>([])
const sending = ref(false)
const loadingOlder = ref(false)
const hasOlder = ref(true)
const scroller = ref<HTMLElement>()
const pinToBottom = ref(true)
const closedAt = ref<string | null>(null)
const isClosed = computed(() => Boolean(closedAt.value))
let lastReadId = 0

const offline = ref(false)
const reserved = ref<ReservedContact | null>(null)
const reserveSaving = ref(false)
const agentName = computed(() => profile.value?.nickname?.trim() || '客服顾问')
const talkingWith = computed(() => `您正在与${agentName.value}沟通`)
const serviceStart = computed(() => profile.value?.serviceStart || '09:00')
const serviceEnd = computed(() => profile.value?.serviceEnd || '21:00')
const serviceHoursText = computed(() =>
  serviceStart.value === serviceEnd.value ? '全天在线' : `${serviceStart.value}-${serviceEnd.value}`,
)
const isOnline = computed(() => !offline.value && profile.value?.online !== false)
const splashEnabled = computed(() => profile.value?.splashEnabled !== false)
const splashAvatar = computed(() =>
  profile.value?.splashAvatar
  || profile.value?.splashAvatarOriginal
  || profile.value?.avatar
  || profile.value?.avatarOriginal
  || '',
)
const splashAvatarThumb = computed(() =>
  profile.value?.splashAvatarThumb
  || profile.value?.splashAvatar
  || '',
)
const agentAvatar = computed(() => profile.value?.avatar || '')
const agentAvatarThumb = computed(() => profile.value?.avatarThumb || '')
const welcomeAvatar = computed(() => profile.value?.welcomeAvatar || agentAvatar.value)
const welcomeAvatarThumb = computed(() =>
  profile.value?.welcomeAvatar
    ? (profile.value.welcomeAvatarThumb || profile.value.welcomeAvatar)
    : agentAvatarThumb.value,
)
const splashBrand = computed(() => {
  if (!profile.value) return ''
  return profile.value.splashWatermark?.trim() || '在线客服'
})
// 默认就显示开屏，避免先闪一下对话页再弹开屏
const splashVisible = ref(true)
const splashReady = ref(false)
// 资料没回来前不挂开屏，避免先出现一层默认「在线客服」页
const waitingProfile = computed(() => !profile.value && !missing.value)

function onSplashDone() {
  splashVisible.value = false
}

const splashCovering = computed(() => {
  if (waitingProfile.value) return true
  return splashVisible.value && splashEnabled.value
})
const showTopbar = computed(() => !splashCovering.value && !loading.value && !missing.value)

const welcomeText = computed(
  () => `服务时间 ${serviceHoursText.value}，我们会尽快回复。`,
)

function applyPageTitle() {
  document.title = profile.value ? talkingWith.value : '在线客服'
}

type TimelineItem =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'message'; key: string; message: ChatMessage }
  | { kind: 'welcome'; key: string; text: ChatMessage; image: ChatMessage }

function dayKey(value: string) {
  const date = new Date(value)
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

function dayLabel(value: string) {
  const date = new Date(value)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const clock = formatClock(value)
  if (sameDay) return `今天 ${clock}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  if (isYesterday) return `昨天 ${clock}`
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${clock}`
}

const timeline = computed<TimelineItem[]>(() => {
  const items: TimelineItem[] = []
  let last = ''
  const pair = welcomePair(messages.value)
  const skip = pair ? new Set([pair.text.id, pair.image.id]) : new Set<number>()

  function pushDay(createdAt: string) {
    const key = dayKey(createdAt)
    if (key === last) return
    last = key
    items.push({ kind: 'day', key: `day-${key}`, label: dayLabel(createdAt) })
  }

  if (pair) {
    const earlier = pair.text.id < pair.image.id ? pair.text : pair.image
    pushDay(earlier.createdAt)
    items.push({ kind: 'welcome', key: `welcome-${pair.text.id}-${pair.image.id}`, text: pair.text, image: pair.image })
  }
  for (const message of messages.value) {
    if (skip.has(message.id)) continue
    pushDay(message.createdAt)
    items.push({ kind: 'message', key: `msg-${message.id}`, message })
  }
  return items
})

function persistToken(value: string) {
  token.value = value
  if (value && channelKey.value) localStorage.setItem(visitorTokenKey(channelKey.value), value)
}

function storedToken() {
  if (!channelKey.value) return ''
  return localStorage.getItem(visitorTokenKey(channelKey.value)) || ''
}

async function scrollToBottom(smooth = false) {
  await nextTick()
  const el = scroller.value
  if (!el) return
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
}

function upsertMessage(message: ChatMessage) {
  const index = messages.value.findIndex((row) => row.id === message.id)
  if (index >= 0) messages.value[index] = { ...messages.value[index], ...message }
  else {
    messages.value.push(message)
    messages.value.sort((a, b) => a.id - b.id)
  }
}

async function markVisibleRead() {
  if (!token.value || !apiSlug() || !messages.value.length) return
  const staffMessages = messages.value.filter((item) => item.senderType !== 'visitor')
  if (!staffMessages.length) return
  const upToId = staffMessages[staffMessages.length - 1].id
  if (upToId <= lastReadId) return
  try {
    await csApi.markRead(apiSlug(), token.value, upToId)
    lastReadId = upToId
  } catch {
    // read receipt is best-effort
  }
}

function friendlyMissingMessage(message: string) {
  const text = message.trim()
  if (text.includes('失效')) return '该对话链接已失效'
  if (text.includes('客服不存在') || text.includes('已停用')) {
    return '该客服不存在或已停用，请确认对话链接后重试。'
  }
  if (text.includes('请确认对话链接')) return '请确认对话链接后重试。'
  if (!text || text === '请求失败' || /[A-Za-z]/.test(text)) return '网络异常，请稍后重试'
  return text
}

function markMissing(error: unknown) {
  const message = error instanceof Error ? error.message : '该客服不存在或已停用，请确认对话链接后重试。'
  missing.value = true
  offline.value = false
  splashVisible.value = false
  splashReady.value = false
  missingMessage.value = friendlyMissingMessage(message)
}

async function loadReserve() {
  reserved.value = await csApi.fetchReserve(apiSlug(), storedToken() || undefined)
}

function markOffline() {
  offline.value = true
  // 不在服务时间也先播完整水印开屏，结束再进预留页
  if (!splashEnabled.value) {
    splashVisible.value = false
    splashReady.value = false
  } else if (splashVisible.value) {
    splashReady.value = true
  }
  void loadReserve()
}

async function submitReserve(payload: { name: string; phone: string }) {
  if (!apiSlug()) return
  reserveSaving.value = true
  try {
    const row = await csApi.submitReserve(apiSlug(), {
      ...payload,
      visitorToken: storedToken() || undefined,
    })
    if (row.token) persistToken(row.token)
    reserved.value = row
    ElMessage.success('已预留，客服上班后会尽快联系您')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '预留失败，请稍后重试')
  } finally {
    reserveSaving.value = false
  }
}

async function bootstrap() {
  loading.value = true
  missing.value = false
  offline.value = false
  reserved.value = null
  splashReady.value = false
  // 不要在这里重置 splashVisible：首帧就要显示开屏，
  // 等 profile 回来再决定是否隐藏（没配开屏的客服在下面会关掉）
  profile.value = null
  messages.value = []
  conversationId.value = null
  closedAt.value = null
  lastReadId = 0
  resolvedSlug.value = ''
  applyPageTitle()
  if (expiredPath.value) {
    markMissing(new Error('该对话链接已失效'))
    loading.value = false
    return
  }
  if (!hostMode.value && !slug.value) {
    markMissing(new Error('请确认对话链接后重试。'))
    loading.value = false
    return
  }
  try {
    profile.value = hostMode.value ? await csApi.fetchHostChannel() : await csApi.fetchChannel(slug.value)
    resolvedSlug.value = profile.value.chatSlug || slug.value
    if (hostMode.value && !resolvedSlug.value) throw new Error('该对话链接已失效')
    applyPageTitle()
  } catch (error) {
    markMissing(error)
    loading.value = false
    return
  }
  if (profile.value.online === false) {
    markOffline()
    loading.value = false
    return
  }
  // 客服没配开屏 → 立刻收掉；配了就保留（已经在显示）
  if (!splashEnabled.value) splashVisible.value = false
  try {
    const session = await csApi.openSession(apiSlug(), storedToken() || undefined)
    persistToken(session.token)
    conversationId.value = session.conversationId
    if (session.profile.chatSlug) resolvedSlug.value = session.profile.chatSlug
    profile.value = {
      ...profile.value,
      nickname: session.profile.nickname || profile.value.nickname,
      avatar: session.profile.avatar || profile.value.avatar,
      avatarThumb: session.profile.avatarThumb || profile.value.avatarThumb,
      welcomeAvatar: session.profile.welcomeAvatar ?? profile.value.welcomeAvatar,
      welcomeAvatarThumb: session.profile.welcomeAvatarThumb ?? profile.value.welcomeAvatarThumb,
    }
    applyPageTitle()
    messages.value = session.messages
    closedAt.value = session.closedAt || null
    hasOlder.value = session.messages.length >= 50
    pinToBottom.value = true
    await scrollToBottom()
    await markVisibleRead()
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message.includes('不在服务时间')) markOffline()
    else markMissing(error)
  } finally {
    loading.value = false
    if (splashVisible.value && !missing.value) splashReady.value = true
  }
}

async function loadOlder() {
  if (loadingOlder.value || !hasOlder.value || !token.value || !messages.value.length) return
  const el = scroller.value
  const before = el ? el.scrollHeight - el.scrollTop : 0
  loadingOlder.value = true
  try {
    const older = await csApi.listMessages(apiSlug(), token.value, {
      beforeId: messages.value[0].id,
      limit: 50,
    })
    if (older.length < 50) hasOlder.value = false
    if (!older.length) return
    const existing = new Set(messages.value.map((item) => item.id))
    messages.value = [...older.filter((item) => !existing.has(item.id)), ...messages.value]
    await nextTick()
    if (el) el.scrollTop = el.scrollHeight - before
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载消息失败')
  } finally {
    loadingOlder.value = false
  }
}

function onScroll() {
  const el = scroller.value
  if (!el) return
  pinToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  if (el.scrollTop < 48) loadOlder()
}

async function send(payload: { type: MessageType; content: string }) {
  if (!token.value || isClosed.value) return
  sending.value = true
  try {
    const message = await csApi.sendMessage(apiSlug(), token.value, payload)
    upsertMessage(message)
    if (!message.recalled) playNotifySound()
    pinToBottom.value = true
    await scrollToBottom(true)
  } catch (error) {
    const message = error instanceof Error ? error.message : '发送失败'
    if (message.includes('对话已关闭')) {
      closedAt.value = closedAt.value || new Date().toISOString()
    }
    ElMessage.error(message)
  } finally {
    sending.value = false
  }
}

async function uploadAndSend(file: File) {
  if (!token.value || isClosed.value) return
  sending.value = true
  try {
    const uploaded = await csApi.upload(apiSlug(), token.value, file)
    const content = uploaded.type === 'file' ? fileMessageContent(uploaded) : uploaded.path
    await send({ type: uploaded.type, content })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '上传失败')
    sending.value = false
  }
}

let socketSend: (event: string, data?: Record<string, unknown>) => boolean = () => false

const voiceCall = useVoiceCall({
  sendEvent: (event, data) => socketSend(event, data),
  conversationId,
  fetchIceServers: async () => {
    const cfg = await csApi.fetchWebRtcConfig(token.value)
    return cfg.iceServers || []
  },
  onIncoming: () => playNotifySound(),
})

const { sendEvent: socketSendEvent } = useChatSocket({
  token,
  conversationId,
  enabled: computed(() => Boolean(token.value && conversationId.value && !missing.value)),
  onMessage: (message) => {
    const existed = messages.value.some((item) => item.id === message.id)
    upsertMessage(message)
    if (pinToBottom.value) scrollToBottom(true)
    if (message.senderType !== 'visitor') markVisibleRead()
    if (!existed && !message.recalled) playNotifySound()
  },
  onRemoved: (payload) => {
    if (payload.conversationId !== conversationId.value) return
    messages.value = messages.value.filter((item) => item.id !== payload.id)
  },
  onClosed: (payload) => {
    if (payload.conversationId !== conversationId.value) return
    closedAt.value = payload.closedAt || null
  },
  onCall: (event, data) => {
    void voiceCall.onEvent(event, data)
  },
})
socketSend = socketSendEvent

watch(
  () => [slug.value, hostMode.value, expiredPath.value] as const,
  () => {
    if (slug.value || hostMode.value || expiredPath.value) bootstrap()
  },
)

watch(talkingWith, () => {
  if (profile.value) applyPageTitle()
})

watch(
  () => !splashCovering.value && !loading.value && !missing.value && !offline.value,
  (ready) => {
    if (ready) void scrollToBottom()
  },
  { flush: 'post' },
)

let syncTimer: number | null = null
let syncing = false

async function syncLive() {
  if (syncing || !token.value || !apiSlug() || missing.value || offline.value) return
  syncing = true
  try {
    const list = await csApi.listMessages(apiSlug(), token.value, { limit: 50 })
    const known = new Set(messages.value.map((item) => item.id))
    for (const message of list) {
      const existed = known.has(message.id)
      upsertMessage(message)
      if (!existed && !message.recalled) playNotifySound()
    }
    await markVisibleRead()
  } catch {
    // next tick will retry
  } finally {
    syncing = false
  }
}

function onPageVisible() {
  if (document.visibilityState === 'visible') syncLive()
}

onMounted(() => {
  armNotifySound()
  applyPageTitle()
  if (slug.value || hostMode.value || expiredPath.value) bootstrap()
  syncTimer = window.setInterval(() => {
    syncLive()
  }, 4000)
  document.addEventListener('visibilitychange', onPageVisible)
})

onUnmounted(() => {
  if (syncTimer != null) window.clearInterval(syncTimer)
  document.removeEventListener('visibilitychange', onPageVisible)
})
</script>

<template>
  <div v-if="waitingProfile" class="splash-hold" aria-hidden="true"></div>
  <SplashScreen
    v-else-if="splashCovering"
    :ready="splashReady"
    :enabled="splashEnabled"
    :title="splashBrand"
    :watermark="splashBrand"
    :avatar="splashAvatar"
    :thumb="splashAvatarThumb"
    :fallback-avatar="agentAvatar || profile?.avatarOriginal || ''"
    @done="onSplashDone"
  />
  <div v-else class="page" :class="{ missing: missing && !loading, 'no-topbar': !showTopbar }">
    <header v-if="showTopbar" class="topbar">
      <div v-if="!missing && (profile || loading)" class="agent">
        <CsAvatar :size="32" :src="agentAvatar" :thumb="agentAvatarThumb" :name="agentName" />
        <div class="agent-meta">
          <strong>{{ agentName }}</strong>
          <small :class="{ off: !isOnline }"><i></i>{{ isOnline ? '在线' : '休息中' }}</small>
        </div>
      </div>
    </header>

    <main class="stage">
      <section v-if="missing" class="empty-card error-card">
        <div class="brand-icon" aria-hidden="true">
          <CsAvatar :size="44" :src="agentAvatar" :thumb="agentAvatarThumb" :name="agentName" />
        </div>
        <h1>暂时无法提供咨询</h1>
        <p>{{ missingMessage }}</p>
      </section>

      <section v-else-if="offline" class="empty-card reserve-card">
        <CsAvatar :size="64" :src="agentAvatar" :thumb="agentAvatarThumb" :name="agentName" />
        <h1>当前不在服务时间</h1>
        <p>{{ agentName }} 的服务时间是 {{ serviceHoursText }}。</p>
        <OfflineReserveCard :reserved="reserved" :saving="reserveSaving" @submit="submitReserve" />
      </section>

      <section v-else-if="loading" class="window loading-view" v-loading="true">
        <div class="loading-label">正在进入会话…</div>
      </section>

      <section v-else class="window">
        <div class="window-meta">
          <span>服务时间 <strong>{{ serviceHoursText }}</strong></span>
          <span class="aside">{{ talkingWith }}</span>
          <span class="aside-mobile">{{ talkingWith }}</span>
        </div>

        <div class="messages-shell">
          <ChatWatermark :text="splashBrand" />
          <div ref="scroller" class="messages" @scroll="onScroll">
            <div class="thread">
            <div v-if="loadingOlder" class="older">加载更早的消息…</div>

            <div class="welcome">
              <div class="welcome-icon" aria-hidden="true">
                <CsAvatar :size="28" :src="welcomeAvatar" :thumb="welcomeAvatarThumb" :name="agentName" />
              </div>
              <div class="welcome-copy">
                <strong>{{ talkingWith }}</strong>
                <p>{{ welcomeText }}</p>
              </div>
            </div>

            <template v-for="item in timeline" :key="item.key">
              <div v-if="item.kind === 'day'" class="day">{{ item.label }}</div>
              <MessageBubble
                v-else-if="item.kind === 'welcome'"
                mode="visitor"
                skin="official"
                :message="item.image"
                :caption="item.text.content"
                :agent-name="agentName"
                :agent-avatar="agentAvatar"
                :agent-avatar-thumb="agentAvatarThumb"
              />
              <MessageBubble
                v-else
                mode="visitor"
                skin="official"
                :message="item.message"
                :agent-name="agentName"
                :agent-avatar="agentAvatar"
                :agent-avatar-thumb="agentAvatarThumb"
              />
            </template>
            </div>
          </div>
        </div>

        <div class="dock">
          <p v-if="isClosed" class="closed-tip">对话已关闭</p>
          <Composer
            v-else
            :sending="sending"
            :disabled="isClosed"
            show-voice-call
            placeholder="请输入您要咨询的内容"
            @send="send"
            @upload="uploadAndSend"
            @voice-call="voiceCall.invite()"
          />
          <p class="footnote">服务时间 {{ serviceHoursText }}</p>
        </div>
      </section>
    </main>

  </div>

  <VoiceCallOverlay
    :visible="voiceCall.visible.value"
    :phase="voiceCall.phase.value"
    :outgoing="voiceCall.outgoing.value"
    :status-text="voiceCall.statusText.value"
    :duration-label="voiceCall.durationLabel.value"
    :muted="voiceCall.muted.value"
    :peer-name="agentName"
    :peer-avatar="agentAvatar"
    :peer-avatar-thumb="agentAvatarThumb"
    @accept="voiceCall.accept()"
    @reject="voiceCall.reject()"
    @hangup="voiceCall.hangup()"
    @toggle-mute="voiceCall.toggleMute()"
    :mic-blocked="voiceCall.micBlocked.value"
    @retry-mic="voiceCall.retryMicrophone()"
  />
</template>

<style scoped>
.splash-hold {
  position: fixed;
  inset: 0;
  z-index: 4000;
  background: linear-gradient(180deg, #fff 0%, #f7fbfa 55%, #f4f8f7 100%);
}

.page {
  min-height: 100vh;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: #f7fafc;
  color: var(--hz-ink);
}

.topbar {
  flex: none;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 12px;
  padding: 0 16px;
  background: #0d7a70;
  color: #fff;
}

.agent {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.agent :deep(.cs-avatar) {
  background: #d7ebe6;
  color: #0b6e64;
  font-weight: 600;
  flex: none;
}

.agent-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.2;
}

.agent-meta strong {
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 70vw;
}

.agent-meta small {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.86);
}

.agent-meta small i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #9be3b0;
}

.agent-meta small.off {
  color: rgba(255, 255, 255, 0.8);
}

.agent-meta small.off i {
  background: #f0c37a;
}

.empty-card :deep(.cs-avatar) {
  background: #d7ebe6;
  color: #0b6e64;
  font-weight: 600;
}

.stage {
  flex: 1;
  min-height: 0;
  display: flex;
  justify-content: center;
  align-items: stretch;
  padding: 0;
  background: #ffffff;
}

.window,
.empty-card {
  width: 100%;
  max-width: none;
  background: #fff;
  border-radius: 0;
  box-shadow: none;
}

.window {
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.loading-label {
  flex: 1;
  min-height: 320px;
}

.empty-card {
  max-width: 640px;
  margin: 48px auto;
  min-height: min(560px, calc(100vh - 104px));
  border-radius: 12px;
  box-shadow: 0 10px 36px rgba(16, 48, 44, 0.08);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 48px 32px;
}

.empty-card h1 {
  margin: 16px 0 8px;
  font-size: 20px;
  font-weight: 700;
}

.empty-card p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
  line-height: 1.6;
}

.brand-icon {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  overflow: hidden;
  background: #dceeea;
  color: var(--hz-primary-deep);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.brand-icon :deep(.cs-avatar) {
  background: #dceeea;
  color: var(--hz-primary-deep);
  font-weight: 600;
}

.window-meta {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 24px;
  border-bottom: 1px solid #edf2f0;
  background: #f7faf8;
  color: var(--hz-muted);
  font-size: 12px;
}

.window-meta strong {
  color: var(--hz-ink);
  font-weight: 650;
}

.aside-mobile {
  display: none;
  color: var(--hz-muted);
}

.messages-shell {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: #ffffff;
}

.messages-shell :deep(.watermark) {
  z-index: 0;
}

.messages {
  position: relative;
  z-index: 1;
  height: 100%;
  overflow: auto;
  padding: 0;
  background: transparent;
}

.thread {
  position: relative;
  z-index: 1;
  max-width: 880px;
  margin: 0 auto;
  padding: 18px 24px 12px;
}

.welcome {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 8px 10px;
  margin-bottom: 10px;
  background: #fff;
  border: 1px solid #e6eeeb;
  border-radius: 8px;
}

.welcome-icon {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  overflow: hidden;
  flex: none;
}

.welcome-icon :deep(.cs-avatar) {
  background: #dceeea;
  color: var(--hz-primary-deep);
  font-weight: 600;
}

.welcome-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
}

.eyebrow {
  font-size: 12px;
  color: var(--hz-muted);
}

.welcome-copy strong {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.welcome-copy p {
  margin: 1px 0 0;
  color: var(--hz-muted);
  font-size: 12px;
  line-height: 1.45;
}

.day {
  width: fit-content;
  margin: 4px auto 14px;
  padding: 2px 10px;
  border-radius: 999px;
  background: #e7eeec;
  color: var(--hz-muted);
  font-size: 12px;
}

.older {
  text-align: center;
  color: var(--hz-muted);
  font-size: 12px;
  padding: 4px 0 12px;
}

.dock {
  flex: none;
  background: #fff;
  border-top: 1px solid #edf2f0;
}

.dock :deep(.composer) {
  max-width: 880px;
  margin: 0 auto;
  border-top: 0;
}

.fn-mobile {
  display: none;
}

.closed-tip {
  margin: 0;
  padding: 12px 16px;
  text-align: center;
  color: var(--hz-muted);
  font-size: 14px;
  background: #f7f8f8;
  border-top: 1px solid var(--hz-line);
}

.footnote {
  margin: 0;
  padding: 0 14px 10px;
  text-align: center;
  color: var(--hz-muted);
  font-size: 12px;
}

@media (max-width: 800px) {
  .page {
    height: 100dvh;
    min-height: 100dvh;
  }

  .topbar {
    height: auto;
    min-height: 64px;
    padding: calc(10px + env(safe-area-inset-top, 0px)) 16px 12px;
  }

  .agent {
    flex: 1;
    gap: 10px;
  }

  .agent :deep(.cs-avatar) {
    width: 44px;
    height: 44px;
    font-size: 16px;
  }

  .agent-meta strong {
    max-width: none;
    font-size: 17px;
    line-height: 1.3;
  }

  .agent-meta small {
    font-size: 12px;
  }

  .agent-meta small i {
    width: 7px;
    height: 7px;
  }

  .window-meta,
  .thread {
    padding-left: 14px;
    padding-right: 14px;
  }

  .window-meta {
    padding-top: 8px;
    padding-bottom: 8px;
    font-size: 13px;
    gap: 6px 12px;
    flex-wrap: wrap;
  }

  .thread {
    padding-top: 16px;
    padding-bottom: 18px;
  }

  .brand-icon {
    width: 52px;
    height: 52px;
  }

  .brand-icon :deep(.cs-avatar) {
    width: 52px;
    height: 52px;
    font-size: 18px;
  }

  .welcome {
    padding: 8px 10px;
    margin-bottom: 10px;
  }

  .welcome-copy strong {
    font-size: 13px;
  }

  .welcome-copy p {
    font-size: 12px;
    line-height: 1.45;
  }

  .day {
    font-size: 13px;
    padding: 3px 12px;
  }

  .empty-card {
    margin: 0;
    min-height: calc(100dvh - 64px);
    border-radius: 0;
    box-shadow: none;
    padding: 32px 20px;
  }

  .empty-card h1 {
    font-size: 22px;
  }

  .empty-card p {
    font-size: 15px;
  }

  .fn-full {
    display: none;
  }

  .fn-mobile {
    display: inline;
  }

  .aside {
    display: none;
  }

  .aside-mobile {
    display: inline;
  }

  .dock {
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }

  .dock :deep(.composer) {
    padding: 10px 12px 12px;
  }

  .dock :deep(.hit) {
    width: 44px;
    height: 44px;
  }

  .dock :deep(.tools .el-button) {
    --el-button-size: 44px;
    box-sizing: border-box;
    width: 44px !important;
    height: 44px !important;
    min-width: 44px !important;
    min-height: 44px !important;
    padding: 0 !important;
    border: 0 !important;
    font-size: 22px;
  }

  .dock :deep(.el-textarea__inner) {
    font-size: 16px !important;
    line-height: 1.5;
  }

  .dock :deep(.box > .el-button) {
    --el-button-size: 44px;
    box-sizing: border-box;
    height: 44px !important;
    min-height: 44px !important;
    min-width: 64px;
    padding: 0 18px !important;
    border-width: 0 !important;
    font-size: 16px;
  }

  .footnote {
    padding-bottom: 10px;
  }
}

.page.no-topbar {
  background: #fff;
}

.page.no-topbar .stage,
.page.no-topbar .error-card,
.page.no-topbar .loading-view {
  width: 100%;
  max-width: none;
  margin: 0;
  min-height: 100vh;
  min-height: 100dvh;
  border-radius: 0;
  box-shadow: none;
}
</style>
