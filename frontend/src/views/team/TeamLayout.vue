<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Cellphone, ChatDotRound, Goods, Link, Monitor, Promotion, Setting, Share, User, Wallet } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import WorkbenchLayout from '@/components/cs/WorkbenchLayout.vue'
import { useSessionStore } from '@/stores/session'
import { useChatSocket } from '@/composables/useChatSocket'
import { usePresenceStore } from '@/stores/presence'
import { armNotifySound } from '@/utils/notifySound'
import { useTeamStore } from '@/stores/team'
import { fetchPortalOverview } from '@/api/portal'

const router = useRouter()
const route = useRoute()
const session = useSessionStore()
const team = useTeamStore()
const presence = usePresenceStore()
const portalEnabled = ref(false)

useChatSocket({
  token: () => session.state.token,
  conversationId: () => null,
  enabled: () => Boolean(session.state.token),
  onPresence: (payload) => presence.apply(payload),
})

const menus = computed(() => {
  const items: any[] = [{ path: '/home/chats', label: '对话', icon: ChatDotRound }]

  // 客服与域名
  const group1: any[] = []
  if (team.showAgentsNav) group1.push({ path: '/home/agents', label: '客服管理', icon: User })
  group1.push({ path: '/home/domains', label: '固定域名管理', icon: Link })
  if (group1.length) items.push({ label: '客服与域名', icon: User, children: group1 })

  // 域名服务
  const group2: any[] = [
    { path: '/home/market', label: '域名商城', icon: Goods },
    { path: '/home/wallet', label: '我的钱包', icon: Wallet },
    { path: '/home/my-sites', label: '我的站点', icon: Monitor },
  ]
  if (portalEnabled.value) group2.push({ path: '/home/portal', label: '入口部署', icon: Promotion })
  items.push({ label: '域名服务', icon: Goods, children: group2 })

  // 托管与部署
  const onDeployPage =
    route.path.startsWith('/home/hosted-accounts') || route.path.startsWith('/home/deploy-links')
  if (team.showDeployNav || onDeployPage) {
    items.push({
      label: '托管与部署',
      icon: Share,
      children: [
        { path: '/home/hosted-accounts', label: '托管账号', icon: Cellphone },
        { path: '/home/deploy-links', label: '部署链接', icon: Share },
      ],
    })
  }

  items.push({ path: '/home/settings', label: '设置', icon: Setting })
  return items
})

const displayName = computed(
  () => team.profile?.nickname || session.state.user?.username || '',
)

async function logout() {
  await session.logoutUser()
  ElMessage.success('已退出登录')
  await router.replace('/login')
}

onMounted(() => {
  armNotifySound()
  team.loadProfile().catch(() => {})
  team.loadAgents().catch(() => {})
  team.loadDeployNav().catch(() => {})
  fetchPortalOverview()
    .then((ov) => { portalEnabled.value = ov.enabled })
    .catch(() => {})
})
</script>

<template>
  <WorkbenchLayout
    :menus="menus"
    storage-key="hzx-team-sidebar-collapsed"
    :display-name="displayName"
    role-label="一级团队"
    :avatar-url="team.profile?.avatar"
    :avatar-thumb="team.profile?.avatarThumb || team.profile?.csAvatarThumb"
    :bar-name="session.state.user?.username"
    @logout="logout"
  />
</template>
