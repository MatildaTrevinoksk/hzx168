<script setup lang="ts">
import { computed } from 'vue'
import ChatWorkbench from '@/components/chat/ChatWorkbench.vue'
import { agentStaffApi } from '@/api/staff'
import { useAgentSessionStore } from '@/stores/agentSession'

const session = useAgentSessionStore()
const token = computed(() => session.state.token)
</script>

<template>
  <div class="inbox">
    <ChatWorkbench :api="agentStaffApi" :token="token" />
    </div>
</template>

<style scoped>
.inbox {
  height: 100%;
  min-height: 0;
}
</style>
