<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, InfoFilled } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import Composer from '@/components/chat/Composer.vue'
import ConversationList from '@/components/chat/ConversationList.vue'
import MessageBubble from '@/components/chat/MessageBubble.vue'
import VisitorSidePanel from '@/components/chat/VisitorSidePanel.vue'
import VoiceCallButton from '@/components/chat/VoiceCallButton.vue'
import VoiceCallOverlay from '@/components/chat/VoiceCallOverlay.vue'
import * as csApi from '@/api/cs'
import { useChatSocket } from '@/composables/useChatSocket'
import { useVoiceCall } from '@/composables/useVoiceCall'
import { usePresenceStore } from '@/stores/presence'
import type { ChatMessage, Conversation, ConversationDetail, MessageType, StaffChatApi } from '@/types'
import { fileMessageContent, welcomePair, formatDateTime, reservedParts } from '@/utils/chat'
import { imageFileFromClipboard, imageFilesFromDataTransfer, isFileDrag } from '@/utils/clipboardImage'
import { deviceTitle } from '@/utils/device'
import { armNotifySound, playNotifySound } from '@/utils/notifySound'

const props = defineProps<{
  api: StaffChatApi
  token: string
  showAgentMeta?: boolean
}>()

const presence = usePresenceStore()
const keyword = ref('')
const listLoading = ref(false)
const loadingMore = ref(false)
const conversations = ref<Conversation[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const activeId = ref<number | null>(null)
const detail = ref<ConversationDetail | null>(null)
const messages = ref<ChatMessage[]>([])
const threadLoading = ref(false)
const loadingOlder = ref(false)
const hasOlder = ref(true)
const sending = ref(false)
const dropping = ref(false)
let dragDepth = 0
const remarkSaving = ref(false)
const mobileThread = ref(false)
const detailsOpen = ref(false)
const endingAll = ref(false)
// 每次「全部结束」成功后加一，用来丢弃在此之前发出、之后才返回的列表请求结果
let listEpoch = 0
const scroller = ref<HTMLElement>()
const pinToBottom = ref(true)
let searchTimer: number | null = null

const hasMore = computed(() => conversations.value.length < total.value)
const headerTitle = computed(() => {
  if (!detail.value) return '选择会话'
  return detail.value.remark.trim() || detail.value.visitorPublicId
})

const headerOnline = computed(() => {
  if (!detail.value) return false
  return presence.isVisitorOnline(detail.value.id, detail.value.visitorOnline)
})

const headerRegion = computed(() => {
  if (!detail.value) return ''
  const province = (detail.value.province || '').trim()
  const city = (detail.value.city || '').trim()
  if (province && city && city !== province) return `${province} ${city}`
  return province || city
})

const headerDevice = computed(() => (detail.value ? deviceTitle(detail.value) : ''))

const isClosed = computed(() => Boolean(detail.value?.closedAt))

const hiddenStamp = new Map<number, string>()

function hideStampOf(item: { lastMessageAt?: string | null; lastMessage?: { id?: number } | null; reservedAt?: string | null }) {
  return `${item.lastMessageAt || ''}|${item.lastMessage?.id != null ? String(item.lastMessage.id) : ''}|${item.reservedAt || ''}`
}

function isStillHidden(item: Conversation) {
  if (!hiddenStamp.has(item.id)) return false
  if (hideStampOf(item) !== hiddenStamp.get(item.id)) {
    hiddenStamp.delete(item.id)
    return false
  }
  return true
}

function visibleList(list: Conversation[]) {
  return list.filter((item) => !isStillHidden(item))
}

function revealHidden(conversationId: number) {
  hiddenStamp.delete(conversationId)
}

const headerAgent = computed(() => {
  if (!props.showAgentMeta || !detail.value || detail.value.ownerType !== 'agent') return ''
  return detail.value.agentName || detail.value.agentUsername || '二级客服'
})

function mergeConversation(item: Conversation, reorder = true) {
  const index = conversations.value.findIndex((row) => row.id === item.id)
  if (index < 0) {
    conversations.value.unshift(item)
    total.value = Math.max(total.value, conversations.value.length)
    return
  }
  const next = { ...conversations.value[index], ...item }
  if (reorder) {
    // 新消息到来：置顶（默认行为）
    conversations.value.splice(index, 1)
    conversations.value.unshift(next)
  } else {
    // 只是点开看：原地更新，不打乱顺序
    conversations.value.splice(index, 1, next)
  }
}

function upsertMessage(message: ChatMessage) {
  const index = messages.value.findIndex((row) => row.id === message.id)
  if (index >= 0) {
    messages.value[index] = { ...messages.value[index], ...message }
  } else {
    messages.value.push(message)
    messages.value.sort((a, b) => a.id - b.id)
  }
}

function lastPreview(message: ChatMessage): Conversation['lastMessage'] {
  return {
    id: message.id,
    type: message.type,
    content: message.recalled ? '' : message.content,
    recalled: Boolean(message.recalled),
    createdAt: message.createdAt,
    fileName: message.fileName,
    fileSize: message.fileSize,
  }
}

function applyIncoming(message: ChatMessage, options?: { notify?: boolean }) {
  revealHidden(message.conversationId)
  const isActive = message.conversationId === activeId.value
  const existed = isActive && messages.value.some((row) => row.id === message.id)
  if (isActive) {
    upsertMessage(message)
    if (pinToBottom.value) scrollToBottom()
  }
  if (options?.notify && !existed && !message.recalled) {
    playNotifySound()
  }
  const existing = conversations.value.find((row) => row.id === message.conversationId)
  const sameDetail = isActive && detail.value?.id === message.conversationId ? detail.value : null
  const unreadBump = !isActive && message.senderType === 'visitor' && !message.recalled ? 1 : 0
  mergeConversation({
    id: message.conversationId,
    ownerType: existing?.ownerType || sameDetail?.ownerType || 'team',
    ownerId: existing?.ownerId || sameDetail?.ownerId || 0,
    teamId: existing?.teamId || sameDetail?.teamId || 0,
    visitorId: existing?.visitorId || sameDetail?.visitorId || 0,
    visitorPublicId: existing?.visitorPublicId || sameDetail?.visitorPublicId || '',
    ip: existing?.ip || sameDetail?.ip || '',
    province: existing?.province || sameDetail?.province || '',
    city: existing?.city || sameDetail?.city || '',
    deviceModel: existing?.deviceModel || sameDetail?.deviceModel || '',
    deviceOs: existing?.deviceOs || sameDetail?.deviceOs || '',
    deviceBrowser: existing?.deviceBrowser || sameDetail?.deviceBrowser || '',
    deviceType: existing?.deviceType || sameDetail?.deviceType || '',
    entryUrl: existing?.entryUrl || sameDetail?.entryUrl || '',
    remark: existing?.remark || sameDetail?.remark || '',
    reservedName: existing?.reservedName || sameDetail?.reservedName || '',
    reservedPhone: existing?.reservedPhone || sameDetail?.reservedPhone || '',
    reservedAt: existing?.reservedAt || sameDetail?.reservedAt || null,
    agentName: existing?.agentName || sameDetail?.agentName || '',
    agentUsername: existing?.agentUsername || sameDetail?.agentUsername || '',
    lastMessage: lastPreview(message),
    lastMessageAt: message.createdAt,
    unreadCount: isActive ? 0 : (existing?.unreadCount || 0) + unreadBump,
    visitorOnline: presence.isVisitorOnline(
      message.conversationId,
      existing?.visitorOnline ?? sameDetail?.visitorOnline,
    ),
    createdAt: existing?.createdAt || sameDetail?.createdAt || message.createdAt,
  })
}

async function loadList(reset = false) {
  if (reset) {
    page.value = 1
    listLoading.value = true
  } else {
    if (loadingMore.value || !hasMore.value) return
    loadingMore.value = true
    page.value += 1
  }
  const epoch = listEpoch
  try {
    const result = await props.api.listConversations({
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      pageSize,
    })
    if (epoch !== listEpoch) return
    total.value = result.total
    const incoming = visibleList(result.list)
    if (reset) conversations.value = incoming
    else {
      const seen = new Set(conversations.value.map((item) => item.id))
      conversations.value = [...conversations.value, ...incoming.filter((item) => !seen.has(item.id))]
    }
    presence.hydrateConversations(incoming)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载会话失败')
    if (!reset) page.value = Math.max(1, page.value - 1)
  } finally {
    listLoading.value = false
    loadingMore.value = false
  }
}

function scheduleSearch() {
  if (searchTimer != null) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    loadList(true)
  }, 300)
}

async function scrollToBottom(smooth = false) {
  await nextTick()
  const el = scroller.value
  if (!el) return
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
}

async function openConversation(item: Conversation) {
  activeId.value = item.id
  mobileThread.value = true
  threadLoading.value = true
  hasOlder.value = true
  pinToBottom.value = true
  try {
    const [nextDetail, list] = await Promise.all([
      props.api.getConversation(item.id),
      props.api.listMessages(item.id, { limit: 50 }),
    ])
    if (activeId.value !== item.id) return
    detail.value = nextDetail
    messages.value = list
    presence.hydrateConversations([nextDetail, item])
    mergeConversation({ ...item, ...nextDetail, lastMessage: item.lastMessage, unreadCount: 0 }, false)
    await scrollToBottom()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载会话失败')
  } finally {
    threadLoading.value = false
  }
}

async function loadOlder() {
  if (loadingOlder.value || !hasOlder.value || !activeId.value || !messages.value.length) return
  const el = scroller.value
  const before = el ? el.scrollHeight - el.scrollTop : 0
  loadingOlder.value = true
  try {
    const older = await props.api.listMessages(activeId.value, {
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

function onThreadScroll() {
  const el = scroller.value
  if (!el) return
  pinToBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  if (el.scrollTop < 48) loadOlder()
}

function applyClosed(conversationId: number, closedAt: string | null) {
  if (detail.value?.id === conversationId) {
    detail.value = { ...detail.value, closedAt }
  }
  const current = conversations.value.find((row) => row.id === conversationId)
  if (current) current.closedAt = closedAt
}

async function closeConversation() {
  if (!activeId.value || isClosed.value) return
  try {
    await ElMessageBox.confirm('关闭后将标记为已结束，访客不能再发消息，聊天记录会保留。之后可以由客服重新打开。确定关闭这条对话？', '关闭对话', {
      type: 'warning',
      confirmButtonText: '关闭对话',
      cancelButtonText: '取消',
    })
    const result = await props.api.closeConversation(activeId.value)
    applyClosed(activeId.value, result.closedAt)
    ElMessage.success('对话已关闭')
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '关闭对话失败')
  }
}

async function reopenConversation() {
  if (!activeId.value || !isClosed.value) return
  try {
    const result = await props.api.reopenConversation(activeId.value)
    applyClosed(activeId.value, result?.closedAt ?? null)
    ElMessage.success('对话已重新打开')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '重新打开失败')
  }
}

async function endAllConversations() {
  if (endingAll.value) return
  try {
    await ElMessageBox.confirm(
      '全部结束会清空你账号下的所有会话，只从你自己的会话列表里去掉，不影响对方、其他账号和访客。之后这些会话再有新消息，会重新出现在列表里。确定全部结束？',
      '全部结束',
      {
        type: 'warning',
        confirmButtonText: '全部结束',
        cancelButtonText: '取消',
      },
    )
  } catch {
    return
  }
  endingAll.value = true
  try {
    await props.api.endAllConversations()
    listEpoch += 1
    for (const row of conversations.value) hiddenStamp.set(row.id, hideStampOf(row))
    conversations.value = []
    total.value = 0
    page.value = 1
    keyword.value = ''
    activeId.value = null
    detail.value = null
    messages.value = []
    mobileThread.value = false
    detailsOpen.value = false
    ElMessage.success('已全部结束，会话列表已清空')
    await loadList(true)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '全部结束失败')
  } finally {
    endingAll.value = false
  }
}

async function hideConversation(item: Conversation) {
  try {
    await ElMessageBox.confirm('删除后只从你的列表里去掉，不影响对方和访客。之后这条会话再有新消息，会重新出现在列表里。确定删除？', '删除对话', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    await props.api.hideConversation(item.id)
    hiddenStamp.set(item.id, hideStampOf(item))
    conversations.value = conversations.value.filter((row) => row.id !== item.id)
    total.value = Math.max(0, total.value - 1)
    if (activeId.value === item.id) {
      activeId.value = null
      detail.value = null
      messages.value = []
      mobileThread.value = false
    }
    ElMessage.success('已从列表中删除')
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '删除失败')
  }
}

function onThreadPaste(event: ClipboardEvent) {
  if (!activeId.value || isClosed.value || sending.value) return
  const target = event.target as HTMLElement | null
  if (target?.closest('textarea, input, .el-input, .el-textarea, .side-panel, .col-side')) return
  const file = imageFileFromClipboard(event)
  if (!file) return
  event.preventDefault()
  sendDroppedImages([file])
}

function resetDrop() {
  dragDepth = 0
  dropping.value = false
}

function onThreadDragEnter(event: DragEvent) {
  if (!activeId.value || isClosed.value || !isFileDrag(event)) return
  event.preventDefault()
  dragDepth += 1
  dropping.value = true
}

function onThreadDragOver(event: DragEvent) {
  if (!activeId.value || isClosed.value || !isFileDrag(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onThreadDragLeave() {
  if (!dropping.value) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) dropping.value = false
}

function onThreadDrop(event: DragEvent) {
  resetDrop()
  if (!isFileDrag(event)) return
  event.preventDefault()
  if (!activeId.value || isClosed.value) return
  const files = imageFilesFromDataTransfer(event.dataTransfer)
  if (!files.length) {
    ElMessage.warning('仅支持发送图片')
    return
  }
  sendDroppedImages(files)
}

async function sendDroppedImages(files: File[]) {
  for (const file of files) {
    if (file.size > 10 * 1024 * 1024) {
      ElMessage.warning(`${file.name || '图片'}不能超过 10MB`)
      continue
    }
    await uploadAndSend(file)
  }
}

async function send(payload: { type: MessageType; content: string }) {
  if (!activeId.value || isClosed.value) return
  sending.value = true
  try {
    const message = await props.api.sendMessage(activeId.value, payload)
    applyIncoming(message, { notify: true })
    pinToBottom.value = true
    await scrollToBottom(true)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '发送失败')
  } finally {
    sending.value = false
  }
}

async function uploadAndSend(file: File) {
  if (!activeId.value) return
  sending.value = true
  try {
    const uploaded = await props.api.upload(file)
    const content = uploaded.type === 'file' ? fileMessageContent(uploaded) : uploaded.path
    await send({ type: uploaded.type, content })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '上传失败')
    sending.value = false
  }
}

async function recall(message: ChatMessage) {
  try {
    await ElMessageBox.confirm('确定撤回这条消息？访客侧会直接消失，不会看到撤回提示。', '撤回消息', {
      type: 'warning',
      confirmButtonText: '撤回',
      cancelButtonText: '取消',
    })
    const updated = await props.api.recallMessage(message.id)
    upsertMessage(updated)
    const current = conversations.value.find((row) => row.id === updated.conversationId)
    if (current?.lastMessage?.id === updated.id) {
      current.lastMessage = lastPreview(updated)
    }
    ElMessage.success('已撤回')
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '撤回失败')
  }
}

const threadItems = computed(() => {
  const pair = welcomePair(messages.value)
  if (!pair) {
    return messages.value.map((message) => ({ kind: 'message' as const, key: `msg-${message.id}`, message }))
  }
  const skip = new Set([pair.text.id, pair.image.id])
  return [
    { kind: 'welcome' as const, key: `welcome-${pair.text.id}-${pair.image.id}`, text: pair.text, image: pair.image },
    ...messages.value
      .filter((message) => !skip.has(message.id))
      .map((message) => ({ kind: 'message' as const, key: `msg-${message.id}`, message })),
  ]
})

async function recallWelcome(textMessage: ChatMessage, imageMessage: ChatMessage) {
  try {
    await ElMessageBox.confirm('确定撤回这条欢迎语？访客侧会直接消失，不会看到撤回提示。', '撤回消息', {
      type: 'warning',
      confirmButtonText: '撤回',
      cancelButtonText: '取消',
    })
    const updatedText = await props.api.recallMessage(textMessage.id)
    const updatedImage = await props.api.recallMessage(imageMessage.id)
    upsertMessage(updatedText)
    upsertMessage(updatedImage)
    const current = conversations.value.find((row) => row.id === updatedImage.conversationId || row.id === updatedText.conversationId)
    if (current?.lastMessage && (current.lastMessage.id === updatedText.id || current.lastMessage.id === updatedImage.id)) {
      current.lastMessage = lastPreview(updatedImage.id > updatedText.id ? updatedImage : updatedText)
    }
    ElMessage.success('已撤回')
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '撤回失败')
  }
}

async function saveRemark(remark: string) {
  if (!activeId.value || !detail.value) return
  remarkSaving.value = true
  try {
    const result = await props.api.updateRemark(activeId.value, remark)
    detail.value = {
      ...detail.value,
      remark: result.remark,
      reservedName: result.reservedName ?? detail.value.reservedName,
      reservedPhone: result.reservedPhone ?? detail.value.reservedPhone,
      reservedAt: result.reservedAt ?? detail.value.reservedAt,
    }
    const current = conversations.value.find((row) => row.id === activeId.value)
    if (current) {
      current.remark = result.remark
      if (result.reservedName !== undefined) current.reservedName = result.reservedName
      if (result.reservedPhone !== undefined) current.reservedPhone = result.reservedPhone
      if (result.reservedAt !== undefined) current.reservedAt = result.reservedAt
    }
    ElMessage.success('备注已更新')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存备注失败')
  } finally {
    remarkSaving.value = false
  }
}

function closeThread() {
  mobileThread.value = false
}

let socketSend: (event: string, data?: Record<string, unknown>) => boolean = () => false

const voiceCall = useVoiceCall({
  sendEvent: (event, data) => socketSend(event, data),
  conversationId: () => activeId.value,
  fetchIceServers: async () => {
    const cfg = await csApi.fetchWebRtcConfig(props.token)
    return cfg.iceServers || []
  },
  onIncoming: () => playNotifySound(),
})

const callPeerName = computed(() => {
  if (voiceCall.callConversationId.value && voiceCall.callConversationId.value !== activeId.value) {
    const row = conversations.value.find((item) => item.id === voiceCall.callConversationId.value)
    if (row) return row.remark.trim() || row.visitorPublicId || '访客'
  }
  return headerTitle.value || '访客'
})

const { sendEvent: socketSendEvent } = useChatSocket({
  token: () => props.token,
  conversationId: () => activeId.value,
  enabled: () => Boolean(props.token),
  onMessage: (message) => {
    applyIncoming(message, { notify: true })
  },
  onRecalled: (payload) => {
    if (payload.conversationId !== activeId.value) {
      const current = conversations.value.find((row) => row.id === payload.conversationId)
      if (current?.lastMessage?.id === payload.id) {
        current.lastMessage = current.lastMessage
          ? { ...current.lastMessage, recalled: true, content: '' }
          : current.lastMessage
      }
      return
    }
    const target = messages.value.find((item) => item.id === payload.id)
    if (target) {
      target.recalled = true
      const current = conversations.value.find((row) => row.id === payload.conversationId)
      if (current?.lastMessage?.id === payload.id) {
        current.lastMessage = lastPreview(target)
      }
    }
  },
  onRead: (payload) => {
    if (payload.conversationId !== activeId.value) return
    const idSet = new Set(payload.ids)
    for (const item of messages.value) {
      if (idSet.has(item.id)) item.visitorReadAt = payload.visitorReadAt
    }
  },
  onPresence: (payload) => presence.apply(payload),
  onClosed: (payload) => {
    applyClosed(payload.conversationId, payload.closedAt || null)
  },
  onCall: (event, data) => {
    void voiceCall.onEvent(event, data)
  },
})
socketSend = socketSendEvent

watch(
  () => props.token,
  () => {
    if (props.token) loadList(true)
  },
)

let syncTimer: number | null = null
let syncing = false

function mergeList(list: Conversation[]) {
  const incoming = visibleList(list)
  presence.hydrateConversations(incoming)
  const current = new Map(conversations.value.map((row) => [row.id, row]))
  for (const item of incoming) {
    const prev = current.get(item.id)
    current.set(item.id, prev ? { ...prev, ...item } : item)
  }
  const ordered = incoming.map((item) => current.get(item.id)!).filter(Boolean)
  for (const row of conversations.value) {
    if (isStillHidden(row)) continue
    if (!incoming.some((item) => item.id === row.id)) ordered.push(row)
  }
  conversations.value = ordered
}

async function syncLive() {
  if (syncing || !props.token) return
  syncing = true
  try {
    if (activeId.value) {
      const list = await props.api.listMessages(activeId.value, { limit: 50 })
      const known = new Set(messages.value.map((item) => item.id))
      for (const message of list) {
        if (!known.has(message.id)) applyIncoming(message, { notify: true })
        else upsertMessage(message)
      }
    }
    const epoch = listEpoch
    const result = await props.api.listConversations({
      keyword: keyword.value.trim() || undefined,
      page: 1,
      pageSize,
    })
    if (epoch !== listEpoch) return
    total.value = result.total
    mergeList(result.list)
  } catch {
    // keep silent; next tick will retry
  } finally {
    syncing = false
  }
}

onMounted(() => {
  armNotifySound()
  if (props.token) loadList(true)
  syncTimer = window.setInterval(() => {
    syncLive()
  }, 4000)
})

onUnmounted(() => {
  if (syncTimer != null) window.clearInterval(syncTimer)
})

const reserveTip = computed(() => {
  const item = detail.value
  if (!item?.reservedAt) return null
  return { ...reservedParts(item), at: item.reservedAt }
})

</script>

<template>
  <div class="workbench" :class="{ 'show-thread': mobileThread }">
    <ConversationList
      class="col-list"
      v-model:keyword="keyword"
      :loading="listLoading"
      :loading-more="loadingMore"
      :conversations="conversations"
      :active-id="activeId"
      :show-agent-meta="showAgentMeta"
      :has-more="hasMore"
      :ending-all="endingAll"
      @end-all="endAllConversations"
      @search="loadList(true)"
      @update:keyword="keyword = $event; scheduleSearch()"
      @select="openConversation"
      @remove="hideConversation"
      @load-more="loadList(false)"
    />

    <section class="thread">
      <header class="thread-head">
        <el-button class="back" text @click="closeThread">
          <el-icon><ArrowLeft /></el-icon>
        </el-button>
        <div class="thread-title">
          <div class="title-row">
            <strong>{{ headerTitle }}</strong>
            <span v-if="isClosed" class="ended-tag">已结束</span>
            <span v-if="detail" class="presence" :class="{ on: headerOnline }">
              <i></i>{{ headerOnline ? '在线' : '离线' }}
            </span>
          </div>
          <div v-if="detail && (headerRegion || headerDevice || headerAgent)" class="title-sub">
            <span v-if="headerRegion" class="region">{{ headerRegion }}</span>
            <span v-if="headerDevice" class="region">{{ headerDevice }}</span>
            <span v-if="headerAgent" class="agent-tag">{{ headerAgent }}</span>
          </div>
        </div>
        <div class="head-actions">
          <VoiceCallButton
            v-if="detail && !isClosed"
            :disabled="voiceCall.phase.value !== 'idle'"
            @click="voiceCall.invite()"
          />
          <el-button v-if="detail && !isClosed" size="small" @click="closeConversation">关闭对话</el-button>
          <el-button v-if="detail && isClosed" size="small" type="primary" @click="reopenConversation">重新打开</el-button>
          <el-button class="info-btn" text :disabled="!detail" @click="detailsOpen = true">
            <el-icon><InfoFilled /></el-icon>
          </el-button>
        </div>
      </header>

      <div v-if="!activeId" class="blank">
        <p>选择左侧会话开始回复</p>
        <span>支持文字、图片、视频和表情，可撤回消息并查看访客是否已读</span>
      </div>

      <div
        v-else
        class="thread-body"
        :class="{ dropping }"
        v-loading="threadLoading"
        @paste="onThreadPaste"
        @dragenter="onThreadDragEnter"
        @dragover="onThreadDragOver"
        @dragleave="onThreadDragLeave"
        @drop="onThreadDrop"
      >
        <div v-if="dropping" class="drop-mask">松开即可发送图片</div>
        <div ref="scroller" class="messages" @scroll="onThreadScroll">
          <div v-if="loadingOlder" class="older">加载更早的消息…</div>
          <div v-if="reserveTip" class="reserve-tip">
            <strong>访客预留了联系方式</strong>
            <p v-if="reserveTip.name">姓名：{{ reserveTip.name }}</p>
            <p v-if="reserveTip.phone">手机号：{{ reserveTip.phone }}</p>
            <p v-else-if="reserveTip.line">{{ reserveTip.line }}</p>
            <p>预留时间：{{ formatDateTime(reserveTip.at) }}</p>
          </div>
          <template v-for="item in threadItems" :key="item.key">
            <MessageBubble
              v-if="item.kind === 'welcome'"
              mode="staff"
              :message="item.image"
              :caption="item.text.content"
              @recall="recallWelcome(item.text, item.image)"
            />
            <MessageBubble
              v-else
              mode="staff"
              :message="item.message"
              @recall="recall"
            />
          </template>
          <el-empty v-if="!threadLoading && !messages.length && !reserveTip" description="还没有消息" :image-size="72" />
        </div>
        <div v-if="isClosed" class="closed-bar">
          <span>对话已关闭，访客无法发送</span>
          <el-button size="small" type="primary" @click="reopenConversation">重新打开</el-button>
        </div>
        <Composer
          v-else
          :disabled="!activeId || isClosed"
          :sending="sending"
          allow-file-link
          allow-paste-image
          @send="send"
          @upload="uploadAndSend"
        />
      </div>
    </section>

    <VisitorSidePanel
      class="col-side desktop-side"
      :conversation="detail"
      :show-agent-meta="showAgentMeta"
      :saving="remarkSaving"
      :api="api"
      @save="saveRemark"
    />

    <el-drawer v-model="detailsOpen" title="访客资料" size="320px" class="detail-drawer" append-to-body>
      <VisitorSidePanel
        :conversation="detail"
        :show-agent-meta="showAgentMeta"
        :saving="remarkSaving"
        :api="api"
        @save="saveRemark"
      />
    </el-drawer>

    <VoiceCallOverlay
      :visible="voiceCall.visible.value"
      :phase="voiceCall.phase.value"
      :outgoing="voiceCall.outgoing.value"
      :status-text="voiceCall.statusText.value"
      :duration-label="voiceCall.durationLabel.value"
      :muted="voiceCall.muted.value"
      :peer-name="callPeerName"
      @accept="voiceCall.accept()"
      @reject="voiceCall.reject()"
      @hangup="voiceCall.hangup()"
      @toggle-mute="voiceCall.toggleMute()"
      :mic-blocked="voiceCall.micBlocked.value"
      @retry-mic="voiceCall.retryMicrophone()"
    />
  </div>
</template>

<style scoped>
.workbench {
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr) 280px;
  grid-template-rows: minmax(0, 1fr);
  border: 1px solid var(--hz-line);
  border-radius: 12px;
  overflow: hidden;
  background: #fff;
  box-shadow: 0 1px 2px rgba(11, 110, 100, 0.04);
}

.col-list,
.col-side {
  min-height: 0;
  overflow: hidden;
}

.thread {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #f7faf9;
}

.thread-head {
  min-height: 58px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: #fff;
  border-bottom: 1px solid var(--hz-line);
}

.thread-title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.thread-title strong {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title-sub {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.thread-title .region {
  color: var(--hz-muted);
  font-size: 12px;
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thread-title .presence,
.thread-title .agent-tag {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 4px;
  color: var(--hz-muted);
  font-size: 12px;
  line-height: 1.2;
  white-space: nowrap;
}

.thread-title .presence i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c5cdca;
}

.thread-title .presence.on {
  color: var(--hz-primary-deep);
}

.thread-title .presence.on i {
  background: #19b26b;
}

.thread-title .agent-tag {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 0 8px;
  border-radius: 999px;
  background: #e7f4f1;
  color: var(--hz-primary-deep);
  font-weight: 600;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.ended-tag {
  flex: none;
  font-size: 11px;
  color: #8a9390;
  background: #eef1f0;
  border-radius: 4px;
  padding: 0 6px;
  line-height: 18px;
}

.closed-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--hz-line);
  background: #f7f8f8;
  color: var(--hz-muted);
  font-size: 13px;
}

.back,
.info-btn {
  display: none;
}

.blank {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--hz-muted);
  text-align: center;
  padding: 24px;
}

.blank p {
  margin: 0 0 6px;
  color: var(--hz-ink);
  font-size: 15px;
  font-weight: 600;
}

.blank span {
  font-size: 13px;
  max-width: 280px;
  line-height: 1.6;
}

.thread-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.drop-mask {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  background: rgba(14, 143, 130, 0.12);
  border: 2px dashed var(--hz-primary);
  color: var(--hz-primary-deep);
  font-size: 15px;
  font-weight: 600;
}

.messages {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px 16px 8px;
}

.older {
  text-align: center;
  color: var(--hz-muted);
  font-size: 12px;
  padding: 4px 0 12px;
}

.reserve-tip {
  margin: 8px auto 16px;
  max-width: 360px;
  padding: 12px 14px;
  border-radius: 8px;
  background: #f3faf8;
  border: 1px solid #d7ebe7;
  color: #1a2b28;
  font-size: 13px;
  line-height: 1.6;
  text-align: left;
}

.reserve-tip strong {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
}

.reserve-tip p {
  margin: 0;
  color: #3c5853;
}

@media (max-width: 1100px) {
  .workbench {
    grid-template-columns: 280px minmax(0, 1fr);
  }

  .desktop-side {
    display: none;
  }

  .info-btn {
    display: inline-flex;
  }
}

@media (max-width: 800px) {
  .workbench {
    grid-template-columns: 1fr;
    border-radius: 0;
    border: 0;
  }

  .thread {
    display: none;
  }

  .workbench.show-thread .col-list {
    display: none;
  }

  .workbench.show-thread .thread {
    display: flex;
  }

  .back {
    display: inline-flex;
  }
}
</style>
