import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import * as agentApi from '@/api/agent'
import { AGENT_SESSION_KEY } from '@/config'
import type { AgentProfile } from '@/types'
import { clearOperatorCode } from '@/utils/operatorMode'

interface AgentSessionState {
  token: string
  agent: AgentProfile | null
}

function load(): AgentSessionState {
  const raw = localStorage.getItem(AGENT_SESSION_KEY)
  if (!raw) return { token: '', agent: null }
  try {
    return JSON.parse(raw) as AgentSessionState
  } catch {
    return { token: '', agent: null }
  }
}

export const useAgentSessionStore = defineStore('agentSession', () => {
  const state = ref<AgentSessionState>(load())
  const isAgent = computed(() => Boolean(state.value.token && state.value.agent))

  function persist() {
    localStorage.setItem(AGENT_SESSION_KEY, JSON.stringify(state.value))
  }

  function applyAuth(payload: { token: string; agent: AgentProfile }) {
    state.value = { token: payload.token, agent: payload.agent }
    persist()
  }

  function setAgent(agent: AgentProfile) {
    state.value = { ...state.value, agent }
    persist()
  }

  function clear() {
    state.value = { token: '', agent: null }
    persist()
  }

  async function login(username: string, password: string) {
    const payload = await agentApi.login(username, password)
    clearOperatorCode()
    applyAuth(payload)
  }

  function logout() {
    clear()
  }

  async function refresh() {
    if (!state.value.token) return
    const agent = await agentApi.fetchMe()
    setAgent(agent)
  }

  return {
    state,
    isAgent,
    login,
    logout,
    refresh,
    setAgent,
    applyAuth,
    clear,
  }
})
