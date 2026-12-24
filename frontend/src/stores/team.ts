import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import * as deployApi from '@/api/deploy'
import * as teamApi from '@/api/team'
import { usePresenceStore } from '@/stores/presence'
import type { Agent, DeployLink, HostedAccount, TeamDeployPlatform, TeamProfile } from '@/types'

export const useTeamStore = defineStore('team', () => {
  const profile = ref<TeamProfile | null>(null)
  const agents = ref<Agent[]>([])
  const loading = ref(false)
  // 已启用的部署接口。后端不再按团队授权过滤。
  const grantedPlatforms = ref<TeamDeployPlatform[]>([])
  const hostedAccounts = ref<HostedAccount[]>([])
  const deployLinks = ref<DeployLink[]>([])
  const deployNavUnlocked = ref(false)

  const seatQuota = computed(() => profile.value?.seatQuota ?? -1)
  const enabledAgentCount = computed(() => profile.value?.enabledAgentCount ?? 0)
  const showAgentsNav = computed(() => seatQuota.value !== -1 || agents.value.length > 0)
  const showDeployNav = computed(
    () =>
      deployNavUnlocked.value ||
      grantedPlatforms.value.length > 0 ||
      hostedAccounts.value.length > 0 ||
      deployLinks.value.length > 0,
  )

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
      await loadDeployNav()
    } finally {
      loading.value = false
    }
  }

  async function loadDeployNav() {
    const [platforms, accounts, links] = await Promise.allSettled([
      deployApi.fetchTeamPlatforms(),
      deployApi.fetchHostedAccounts(),
      deployApi.fetchDeployLinks(),
    ])
    if (platforms.status === 'fulfilled') grantedPlatforms.value = platforms.value
    if (accounts.status === 'fulfilled') hostedAccounts.value = accounts.value
    if (links.status === 'fulfilled') deployLinks.value = links.value

    const allSettled =
      platforms.status === 'fulfilled' &&
      accounts.status === 'fulfilled' &&
      links.status === 'fulfilled'
    if (grantedPlatforms.value.length || hostedAccounts.value.length || deployLinks.value.length) {
      deployNavUnlocked.value = true
    } else if (allSettled) {
      deployNavUnlocked.value = false
    }
  }

  function setHostedAccounts(list: HostedAccount[]) {
    hostedAccounts.value = list
  }

  function setDeployLinks(list: DeployLink[]) {
    deployLinks.value = list
  }

  function setProfile(next: TeamProfile) {
    profile.value = next
  }

  return {
    profile,
    agents,
    loading,
    grantedPlatforms,
    hostedAccounts,
    deployLinks,
    seatQuota,
    enabledAgentCount,
    showAgentsNav,
    showDeployNav,
    loadProfile,
    loadAgents,
    loadDeployNav,
    loadAll,
    setProfile,
    setHostedAccounts,
    setDeployLinks,
  }
})

