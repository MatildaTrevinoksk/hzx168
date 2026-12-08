import { onUnmounted, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import type { ChatMessage } from '@/types'
import { chatSocketUrl } from '@/utils/chat'

export interface CsReadPayload {
  conversationId: number
  ids: number[]
  visitorReadAt: string
}

export interface CsIdPayload {
  id: number
  conversationId: number
}

export type CsPresencePayload =
  | { type: 'agent'; id: number; loggedIn: boolean }
  | { type: 'visitor'; conversationId: number; visitorOnline: boolean }

export interface CsClosedPayload {
  conversationId: number
  closedAt?: string | null
}

export interface CsCallActor {
  actorType?: string
  id?: number
}

export interface CsCallPayload {
  callId?: string
  conversationId?: number
  from?: CsCallActor
  to?: CsCallActor
  reason?: string
  sdp?: RTCSessionDescriptionInit
  candidate?: RTCIceCandidateInit | null
}

export type CsCallEvent =
  | 'call.ringing'
  | 'call.accepted'
  | 'call.rejected'
  | 'call.canceled'
  | 'call.ended'
  | 'call.offer'
  | 'call.answer'
  | 'call.ice'
  | 'call.failed'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (!text.startsWith('{')) return value
  try {
    return JSON.parse(text)
  } catch {
    return value
  }
}

function toIdString(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function toConversationId(value: unknown): number | undefined {
  if (value == null || value === '') return undefined
  const num = Number(value)
  return Number.isFinite(num) ? num : undefined
}

function toSdp(value: unknown): RTCSessionDescriptionInit | undefined {
  const parsed = parseMaybeJson(value)
  if (typeof parsed === 'string') {
    // 只有 SDP 文本，没有 type：无法判断 offer/answer，交给调用方按事件名补
    return { type: undefined as unknown as RTCSdpType, sdp: parsed }
  }
  if (isRecord(parsed) && (typeof parsed.sdp === 'string' || typeof parsed.type === 'string')) {
    return parsed as unknown as RTCSessionDescriptionInit
  }
  return undefined
}

function toCandidate(value: unknown): RTCIceCandidateInit | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  const parsed = parseMaybeJson(value)
  if (typeof parsed === 'string') return { candidate: parsed }
  if (isRecord(parsed)) return parsed as RTCIceCandidateInit
  return undefined
}

// 服务端可能把字段放在事件顶层，也可能放在 data 里（data 为对象）
export function normalizeCallPayload(frame: unknown): CsCallPayload {
  const root = isRecord(frame) ? frame : {}
  const nested = isRecord(root.data) ? root.data : {}
  const pick = (key: string) => (nested[key] !== undefined && nested[key] !== null ? nested[key] : root[key])
  return {
    callId: toIdString(pick('callId')) ?? toIdString(pick('call_id')),
    conversationId: toConversationId(pick('conversationId')) ?? toConversationId(pick('conversation_id')),
    from: isRecord(pick('from')) ? (pick('from') as CsCallActor) : undefined,
    to: isRecord(pick('to')) ? (pick('to') as CsCallActor) : undefined,
    reason: typeof pick('reason') === 'string' ? (pick('reason') as string) : undefined,
    sdp: toSdp(pick('sdp')),
    candidate: toCandidate(pick('candidate')),
  }
}

export function useChatSocket(options: {
  token: MaybeRefOrGetter<string>
  conversationId: MaybeRefOrGetter<number | null>
  enabled?: MaybeRefOrGetter<boolean>
  onMessage?: (message: ChatMessage) => void
  onRecalled?: (payload: CsIdPayload) => void
  onRemoved?: (payload: CsIdPayload) => void
  onRead?: (payload: CsReadPayload) => void
  onPresence?: (payload: CsPresencePayload) => void
  onClosed?: (payload: CsClosedPayload) => void
  onCall?: (event: CsCallEvent, data: CsCallPayload) => void
}) {
  const status = ref<'idle' | 'connecting' | 'ready' | 'closed'>('idle')
  let socket: WebSocket | null = null
  let retryTimer: number | null = null
  let delay = 1000
  let closedByUser = false
  let pendingJoin: number | null = null
  let joinTimer: number | null = null
  // 连接尚未就绪时要发的通话信令，ready 后按顺序补发
  let pendingCallFrames: string[] = []
  let socketSeq = 0

  function clearRetry() {
    if (retryTimer != null) {
      window.clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function clearJoinPulse() {
    if (joinTimer != null) {
      window.clearInterval(joinTimer)
      joinTimer = null
    }
  }

  function startJoinPulse() {
    clearJoinPulse()
    joinTimer = window.setInterval(() => {
      const id = currentConversationId()
      if (status.value === 'ready' && id != null) sendJoin(id)
    }, 8000)
  }

  function currentToken() {
    return toValue(options.token)
  }

  function currentConversationId() {
    return toValue(options.conversationId)
  }

  function isEnabled() {
    return options.enabled == null ? true : toValue(options.enabled)
  }

  function sendJoin(conversationId: number) {
    if (!socket || socket.readyState !== WebSocket.OPEN || status.value !== 'ready') {
      pendingJoin = conversationId
      return
    }
    socket.send(JSON.stringify({ event: 'join', conversationId }))
  }

  function sendEvent(event: string, data?: Record<string, unknown>) {
    // 同时放在顶层和 data 里，服务端按哪种方式读都能取到
    const fields = data || {}
    const frame = JSON.stringify({ event, ...fields, data: fields })
    if (!socket || socket.readyState !== WebSocket.OPEN || status.value !== 'ready') {
      // 通话信令不能丢：排队等重连成功后补发（接听/挂断等）
      if (event.startsWith('call.') && isEnabled() && currentToken() && !closedByUser) {
        pendingCallFrames.push(frame)
        if (pendingCallFrames.length > 50) pendingCallFrames.shift()
        return true
      }
      return false
    }
    socket.send(frame)
    return true
  }

  function flushPendingCallFrames() {
    if (!socket || socket.readyState !== WebSocket.OPEN || status.value !== 'ready') return
    const frames = pendingCallFrames
    pendingCallFrames = []
    for (const frame of frames) {
      try {
        socket.send(frame)
      } catch {
        pendingCallFrames.push(frame)
      }
    }
  }

  function scheduleReconnect() {
    if (closedByUser || !isEnabled() || !currentToken()) return
    clearRetry()
    retryTimer = window.setTimeout(() => {
      connect()
    }, delay)
    delay = Math.min(delay * 2, 15000)
  }

  function handlePayload(payload: {
    event?: string
    message?: string
    data?: ChatMessage | CsIdPayload | CsReadPayload | CsPresencePayload | CsClosedPayload | CsCallPayload | { conversationId: number }
  }) {
    if (payload.event === 'ready') {
      status.value = 'ready'
      delay = 1000
      startJoinPulse()
      const id = pendingJoin ?? currentConversationId()
      if (id) sendJoin(id)
      flushPendingCallFrames()
      return
    }
    if (payload.event === 'joined') {
      return
    }
    if (payload.event === 'message' && payload.data) {
      options.onMessage?.(payload.data as ChatMessage)
      return
    }
    if (payload.event === 'presence' && payload.data) {
      options.onPresence?.(payload.data as CsPresencePayload)
      return
    }
    if (payload.event === 'messageRecalled' && payload.data) {
      options.onRecalled?.(payload.data as CsIdPayload)
      return
    }
    if (payload.event === 'messageRemoved' && payload.data) {
      options.onRemoved?.(payload.data as CsIdPayload)
      return
    }
    if (payload.event === 'read' && payload.data) {
      const data = payload.data as CsReadPayload
      options.onRead?.({
        ...data,
        ids: (data.ids || []).map((id) => Number(id)).filter((id) => Number.isFinite(id)),
      })
      return
    }
    if (
      (payload.event === 'conversationClosed' ||
        payload.event === 'closed' ||
        payload.event === 'conversationReopened' ||
        payload.event === 'reopened') &&
      payload.data
    ) {
      const data = payload.data as CsClosedPayload
      if (payload.event === 'conversationReopened' || payload.event === 'reopened') {
        options.onClosed?.({ ...data, closedAt: null })
      } else {
        options.onClosed?.({ ...data, closedAt: data.closedAt || new Date().toISOString() })
      }
      return
    }
    if (payload.event && payload.event.startsWith('call.')) {
      options.onCall?.(payload.event as CsCallEvent, normalizeCallPayload(payload))
    }
  }

  function connect() {
    const token = currentToken()
    if (!isEnabled() || !token || closedByUser) return
    // 已经在连接中就不要再关了重连，否则浏览器会报
    // "WebSocket is closed before the connection is established"
    if (socket && socket.readyState === WebSocket.CONNECTING) return
    teardownSocket()
    status.value = 'connecting'
    const seq = ++socketSeq
    let next: WebSocket
    try {
      next = new WebSocket(chatSocketUrl(token))
    } catch {
      scheduleReconnect()
      return
    }
    socket = next
    next.addEventListener('message', (event) => {
      if (seq !== socketSeq || socket !== next) return
      try {
        handlePayload(JSON.parse(event.data as string))
      } catch {
        // ignore malformed frames
      }
    })
    next.addEventListener('close', (event) => {
      // 旧连接的 close 不能影响新连接
      if (seq !== socketSeq || (socket && socket !== next)) return
      status.value = 'closed'
      socket = null
      if (event.code === 4401) return
      scheduleReconnect()
    })
    socket.addEventListener('error', () => {
      // close handler will reconnect
    })
  }

  function teardownSocket() {
    // 主动关闭：让旧连接的回调全部失效
    socketSeq += 1
    if (!socket) return
    const current = socket
    socket = null
    try {
      current.close()
    } catch {
      // ignore
    }
  }

  function disconnect() {
    closedByUser = true
    clearRetry()
    clearJoinPulse()
    teardownSocket()
    status.value = 'idle'
  }

  function reconnectNow() {
    closedByUser = false
    delay = 1000
    connect()
  }

  watch(
    () => [currentToken(), isEnabled()] as const,
    ([token, enabled]) => {
      closedByUser = false
      if (!token || !enabled) {
        clearRetry()
        clearJoinPulse()
        pendingCallFrames = []
        teardownSocket()
        status.value = 'idle'
        return
      }
      delay = 1000
      connect()
    },
    { immediate: true },
  )

  watch(
    () => currentConversationId(),
    (id) => {
      pendingJoin = id
      if (id) sendJoin(id)
    },
  )

  function onVisible() {
    if (document.visibilityState !== 'visible' || !isEnabled()) return
    if (status.value === 'ready') {
      const id = currentConversationId()
      if (id != null) sendJoin(id)
      return
    }
    if (status.value !== 'connecting') reconnectNow()
  }
  document.addEventListener('visibilitychange', onVisible)

  onUnmounted(() => {
    document.removeEventListener('visibilitychange', onVisible)
    disconnect()
  })

  return { status, reconnectNow, disconnect, sendEvent }
}
