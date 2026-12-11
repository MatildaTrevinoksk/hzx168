<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'
import WorkbenchLayout from '@/components/cs/WorkbenchLayout.vue'
import { useChatSocket } from '@/composables/useChatSocket'
import { usePresenceStore } from '@/stores/presence'
import { armNotifySound } from '@/utils/notifySound'
import { useAgentSessionStore } from '@/stores/agentSession'
import { clearOperatorCode, getOperatorCode, operatorLoginPath } from '@/utils/operatorMode'

const route = useRoute()
const router = useRouter()
const session = useAgentSessionStore()
const presence = usePresenceStore()

useChatSocket({
  token: () => session.state.token,
  conversationId: () => null,
  enabled: () => Boolean(session.state.token),
  onPresence: (payload) => presence.apply(payload),
})

const code = computed(() => String(route.params.code || getOperatorCode()))

// 话务页只有会话：不放任何菜单
const menus: never[] = []

const displayName = computed(
  () => session.state.agent?.nickname || session.state.agent?.name || session.state.agent?.username || '',
)

const avatarUrl = computed(() => session.state.agent?.csAvatar || session.state.agent?.avatar || '')
const avatarThumb = computed(() => session.state.agent?.csAvatarThumb || session.state.agent?.avatarThumb || '')

function backToLogin() {
  const target = operatorLoginPath(code.value)
  session.logout()
  clearOperatorCode()
  router.replace(target)
}

function logout() {
  ElMessage.success('已退出登录')
  backToLogin()
}

onMounted(() => {
  armNotifySound()
  session.refresh().catch(() => {
    backToLogin()
  })
})
</script>

<template>
  <WorkbenchLayout
    :menus="menus"
    hide-sidebar
    storage-key="hzx-hw-sidebar-collapsed"
    :display-name="displayName"
    role-label="话务"
    :avatar-url="avatarUrl"
    :avatar-thumb="avatarThumb"
    :bar-name="session.state.agent?.username"
    @logout="logout"
  />
</template>
