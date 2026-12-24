<script setup lang="ts">
withDefaults(defineProps<{
  compact?: boolean
  inverse?: boolean
  caption?: string
}>(), {
  caption: '管理系统',
})
</script>

<template>
  <div class="logo" :class="{ compact, inverse }">
    <span class="logo-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32" width="28" height="28">
        <circle cx="16" cy="16" r="4" fill="currentColor" />
        <g fill="none" stroke="currentColor" stroke-width="1.8">
          <ellipse cx="16" cy="9.5" rx="3.2" ry="5" />
          <ellipse cx="16" cy="22.5" rx="3.2" ry="5" />
          <ellipse cx="9.5" cy="16" rx="5" ry="3.2" />
          <ellipse cx="22.5" cy="16" rx="5" ry="3.2" />
        </g>
      </svg>
    </span>
    <span class="logo-text">
      <strong>air</strong>
      <small>{{ caption }}</small>
    </span>
  </div>
</template>

<style scoped>
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--hz-primary);
}

.logo-mark {
  display: inline-flex;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  align-items: center;
  justify-content: center;
  background: var(--hz-mint);
  flex: none;
}

.logo-text {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}

.logo-text strong {
  font-size: 20px;
  color: var(--hz-ink);
  font-weight: 700;
}

.logo-text small {
  margin-top: 2px;
  color: var(--hz-muted);
  font-size: 12px;
}

.compact .logo-mark {
  width: 36px;
  height: 36px;
  border-radius: 10px;
}

.compact .logo-text strong {
  font-size: 16px;
}

.compact .logo-text small {
  font-size: 11px;
}

.inverse {
  color: #fff;
}

.inverse .logo-mark {
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
}

.inverse .logo-text strong,
.inverse .logo-text small {
  color: #fff;
}

.inverse .logo-text small {
  opacity: 0.82;
}
</style>
