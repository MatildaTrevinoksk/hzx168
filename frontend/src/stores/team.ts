import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import * as teamApi from '@/api/team'
import { usePresenceStore } from '@/stores/presence'
import type { Agent, TeamProfile } from '@/types'

export const useTeamStore = defineStore('team', () => {
  const profile = ref<TeamProfile | null>(null)
  const agents = ref<Agent[]>([])
  const loading = ref(false)

  const seatQuota = computed(() => profile.value?.seatQuota ?? -1)
  const enabledAgentCount = computed(() => profile.value?.enabledAgentCount ?? 0)
  const showAgentsNav = computed(() => seatQuota.value !== -1 || agents.value.length > 0)

  async function loadProfile() {
    profile.value = await teamApi.fetchProfile()
  }

  async function loadAgents() {
    const result = await teamApi.fetchAgents()
    agents.value = result.list
    usePresenceStore().hydrateAgents(result.list)
    if (profile.value) {
      profile.value = {
        ...profile.value,
        seatQuota: result.seatQuota,
        enabledAgentCount: result.enabledAgentCount,
      }
    }
    return result
  }

  async function loadAll() {
    loading.value = true
    try {
      await loadProfile()
      await loadAgents()
    } finally {
      loading.value = false
    }
  }

  function setProfile(next: TeamProfile) {
    profile.value = next
  }

  return {
    profile,
    agents,
    loading,
    seatQuota,
    enabledAgentCount,
    showAgentsNav,
    loadProfile,
    loadAgents,
    loadAll,
    setProfile,
  }
})
