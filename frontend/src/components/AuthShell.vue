<script setup lang="ts">
import LogoMark from '@/components/LogoMark.vue'

defineProps<{
  title: string
  lead?: string
}>()
</script>

<template>
  <div class="shell">
    <div class="shell-bg" aria-hidden="true" />
    <div class="shell-card">
      <LogoMark />
      <h1>{{ title }}</h1>
      <p v-if="lead" class="lead">{{ lead }}</p>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.shell {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  position: relative;
  overflow: hidden;
}

.shell-bg {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(circle at 12% 18%, rgba(20, 184, 166, 0.22), transparent 32%),
    radial-gradient(circle at 86% 12%, rgba(14, 143, 130, 0.18), transparent 28%),
    radial-gradient(circle at 70% 86%, rgba(11, 110, 100, 0.16), transparent 34%),
    linear-gradient(160deg, #e8f7f4 0%, #f7fbfa 45%, #dff3ef 100%);
}

.shell-bg::after {
  content: "";
  position: absolute;
  inset: 0;
  background-image: radial-gradient(rgba(14, 143, 130, 0.12) 1.2px, transparent 1.2px);
  background-size: 22px 22px;
  mask-image: radial-gradient(circle at 50% 40%, black, transparent 78%);
}

.shell-card {
  width: min(420px, 100%);
  position: relative;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(16px);
  border: 1px solid rgba(213, 235, 231, 0.9);
  border-radius: 20px;
  padding: 28px 24px 24px;
  box-shadow: var(--hz-shadow);
}

h1 {
  margin: 22px 0 6px;
  font-size: 24px;
  font-weight: 700;
}

.lead {
  margin: 0 0 22px;
  color: var(--hz-muted);
  font-size: 14px;
}

@media (max-width: 480px) {
  .shell-card {
    padding: 22px 16px 18px;
    border-radius: 16px;
  }

  h1 {
    font-size: 22px;
  }
}
</style>
