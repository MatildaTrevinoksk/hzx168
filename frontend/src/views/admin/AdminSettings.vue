<script setup lang="ts">
import { ADMIN_PATH } from '@/config'
import CloudflareTokenCard from '@/views/admin/CloudflareTokenCard.vue'
</script>

<template>
  <div class="page">
    <div class="head">
      <h2>设置</h2>
      <p>管理员可以在这里查看、复制和替换 Cloudflare API Token。域名池导入和解析使用这里保存的同一份。</p>
    </div>
    <CloudflareTokenCard />
    <p class="muted">
      拉取域名和导入仍在
      <RouterLink :to="`${ADMIN_PATH}/domain-pool`">域名池</RouterLink>
      。
    </p>
  </div>
</template>

<style scoped>
.page {
  max-width: 860px;
  margin: 0 auto;
}

.head {
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 6px;
  font-size: 22px;
}

.head p,
.muted {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
  line-height: 1.6;
}

.muted {
  font-size: 13px;
}

a {
  color: var(--hz-primary-deep, #0b6e64);
}
</style>


