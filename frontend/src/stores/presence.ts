import { reactive } from 'vue'
import { defineStore } from 'pinia'

export type PresenceEvent =
  | { type: 'agent'; id: number; loggedIn: boolean }
  | { type: 'visitor'; conversationId: number; visitorOnline: boolean }

export const usePresenceStore = defineStore('presence', () => {
  const agents = reactive<Record<number, boolean>>({})
  const visitors = reactive<Record<number, boolean>>({})

  function apply(data: PresenceEvent) {
    if (data.type === 'agent' && Number.isFinite(data.id)) {
      agents[data.id] = Boolean(data.loggedIn)
      return
    }
    if (data.type === 'visitor' && Number.isFinite(data.conversationId)) {
      visitors[data.conversationId] = Boolean(data.visitorOnline)
    }
  }

  function hydrateAgents(list: { id: number; loggedIn?: boolean }[]) {
    for (const row of list) {
      if (row.loggedIn !== undefined) agents[row.id] = row.loggedIn
    }
  }

  function hydrateConversations(list: { id: number; visitorOnline?: boolean }[]) {
    for (const row of list) {
      if (row.visitorOnline !== undefined) visitors[row.id] = row.visitorOnline
    }
  }

  function isAgentLoggedIn(id: number, fallback?: boolean) {
    return agents[id] ?? fallback ?? false
  }

  function isVisitorOnline(id: number, fallback?: boolean) {
    return visitors[id] ?? fallback ?? false
  }

  function removeAgent(id: number) {
    delete agents[id]
  }

  return {
    agents,
    visitors,
    apply,
    hydrateAgents,
    hydrateConversations,
    isAgentLoggedIn,
    isVisitorOnline,
    removeAgent,
  }
})
