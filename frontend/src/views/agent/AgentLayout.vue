<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { ChatDotRound, Setting } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { useRouter } from 'vue-router'
import WorkbenchLayout from '@/components/cs/WorkbenchLayout.vue'
import { useChatSocket } from '@/composables/useChatSocket'
import { usePresenceStore } from '@/stores/presence'
import { armNotifySound } from '@/utils/notifySound'
import { useAgentSessionStore } from '@/stores/agentSession'

const router = useRouter()
const session = useAgentSessionStore()
const presence = usePresenceStore()

useChatSocket({
  token: () => session.state.token,
  conversationId: () => null,
  enabled: () => Boolean(session.state.token),
  onPresence: (payload) => presence.apply(payload),
})

const menus = [
  { path: '/agent/chats', label: '对话', icon: ChatDotRound },
  { path: '/agent/settings', label: '设置', icon: Setting },
]

const displayName = computed(
  () => session.state.agent?.nickname || session.state.agent?.name || session.state.agent?.username || '',
)

const avatarUrl = computed(() => session.state.agent?.csAvatar || session.state.agent?.avatar || '')
const avatarThumb = computed(() => session.state.agent?.csAvatarThumb || session.state.agent?.avatarThumb || '')

async function logout() {
  session.logout()
  ElMessage.success('已退出登录')
  await router.replace('/login')
}

onMounted(() => {
  armNotifySound()
  session.refresh().catch(() => {
    session.logout()
    router.replace('/login')
  })
})
</script>

<template>
  <WorkbenchLayout
    :menus="menus"
    storage-key="hzx-agent-sidebar-collapsed"
    :display-name="displayName"
    role-label="二级客服"
    :avatar-url="avatarUrl"
    :avatar-thumb="avatarThumb"
    :bar-name="session.state.agent?.username"
    @logout="logout"
  />
</template>
