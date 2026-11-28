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
}) {
  const status = ref<'idle' | 'connecting' | 'ready' | 'closed'>('idle')
  let socket: WebSocket | null = null
  let retryTimer: number | null = null
  let delay = 1000
  let closedByUser = false
  let pendingJoin: number | null = null
  let joinTimer: number | null = null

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
    data?: ChatMessage | CsIdPayload | CsReadPayload | CsPresencePayload | CsClosedPayload | { conversationId: number }
  }) {
    if (payload.event === 'ready') {
      status.value = 'ready'
      delay = 1000
      startJoinPulse()
      const id = pendingJoin ?? currentConversationId()
      if (id) sendJoin(id)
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
    }
  }

  function connect() {
    const token = currentToken()
    if (!isEnabled() || !token || closedByUser) return
    teardownSocket()
    status.value = 'connecting'
    try {
      socket = new WebSocket(chatSocketUrl(token))
    } catch {
      scheduleReconnect()
      return
    }
    socket.addEventListener('message', (event) => {
      try {
        handlePayload(JSON.parse(event.data as string))
      } catch {
        // ignore malformed frames
      }
    })
    socket.addEventListener('close', (event) => {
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

  return { status, reconnectNow, disconnect }
}
