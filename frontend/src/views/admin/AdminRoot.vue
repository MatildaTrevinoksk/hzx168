<script setup lang="ts">
import { watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ADMIN_PATH } from '@/config'
import { useSessionStore } from '@/stores/session'
import AdminLogin from '@/views/admin/AdminLogin.vue'
import AdminLayout from '@/views/admin/AdminLayout.vue'

const session = useSessionStore()
const route = useRoute()
const router = useRouter()

watch(
  () => [session.isAdmin, route.path] as const,
  ([isAdmin, path]) => {
    if (isAdmin && path === ADMIN_PATH) {
      router.replace(`${ADMIN_PATH}/users`)
    }
  },
  { immediate: true },
)
</script>

<template>
  <AdminLayout v-if="session.isAdmin" />
  <AdminLogin v-else />
</template>
