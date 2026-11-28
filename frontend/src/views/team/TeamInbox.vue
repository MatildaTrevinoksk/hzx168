<script setup lang="ts">
import { computed } from 'vue'
import ChatWorkbench from '@/components/chat/ChatWorkbench.vue'
import { teamStaffApi } from '@/api/staff'
import { useSessionStore } from '@/stores/session'

const session = useSessionStore()
const token = computed(() => session.state.token)
</script>

<template>
  <div class="inbox">
    <ChatWorkbench :api="teamStaffApi" :token="token" show-agent-meta />
    </div>
</template>

<style scoped>
.inbox {
  height: 100%;
  min-height: 0;
}
</style>
