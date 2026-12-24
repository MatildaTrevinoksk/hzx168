import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { SESSION_KEY } from '@/config'
import * as authApi from '@/api/auth'
import type { PublicUser } from '@/types'

interface SessionState {
  token: string
  user: PublicUser | null
}

function load(): SessionState {
  const raw = localStorage.getItem(SESSION_KEY)
  if (!raw) return { token: '', user: null }
  try {
    return JSON.parse(raw) as SessionState
  } catch {
    return { token: '', user: null }
  }
}

export const useSessionStore = defineStore('session', () => {
  const state = ref<SessionState>(load())

  const isUser = computed(() => state.value.user?.role === 'user')
  const isAdmin = computed(() => state.value.user?.role === 'super_admin')

  function persist() {
    localStorage.setItem(SESSION_KEY, JSON.stringify(state.value))
  }

  function applyAuth(payload: { token: string; user: PublicUser }) {
    state.value = { token: payload.token, user: payload.user }
    persist()
  }

  function updateUser(patch: Partial<PublicUser>) {
    if (!state.value.user) return
    state.value = { ...state.value, user: { ...state.value.user, ...patch } }
    persist()
  }

  function clear() {
    state.value = { token: '', user: null }
    persist()
  }

  async function loginUser(username: string, password: string) {
    const payload = await authApi.login(username, password)
    if (!payload.user || payload.user.role !== 'user') {
      throw new Error('请从超级管理员入口登录')
    }
    applyAuth({ token: payload.token, user: payload.user })
  }

  async function loginAdmin(username: string, password: string) {
    const payload = await authApi.login(username, password)
    if (!payload.user || payload.user.role !== 'super_admin') {
      throw new Error('没有管理员权限')
    }
    applyAuth({ token: payload.token, user: payload.user })
  }

  async function register(payload: { username: string; password: string; turnstileToken: string; inviteCode?: string }) {
    const result = await authApi.register(payload)
    if (!result.user) throw new Error('注册失败')
    applyAuth({ token: result.token, user: result.user })
  }

  async function logoutUser() {
    const token = state.value.token
    clear()
    try {
      if (token) await authApi.logout()
    } catch {
      // local session already cleared
    }
  }

  async function logoutAdmin() {
    const token = state.value.token
    clear()
    try {
      if (token) await authApi.logout()
    } catch {
      // local session already cleared
    }
  }

  return {
    state,
    isUser,
    isAdmin,
    applyAuth,
    updateUser,
    loginUser,
    loginAdmin,
    register,
    logoutUser,
    logoutAdmin,
    clear,
  }
})
