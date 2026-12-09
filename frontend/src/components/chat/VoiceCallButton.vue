<script setup lang="ts">
import { Phone } from '@element-plus/icons-vue'

withDefaults(
  defineProps<{
    disabled?: boolean
    title?: string
  }>(),
  { disabled: false, title: '语音通话' },
)

const emit = defineEmits<{
  click: []
}>()
</script>

<template>
  <button
    type="button"
    class="voice-call-btn"
    :disabled="disabled"
    :title="title"
    :aria-label="title"
    @click="emit('click')"
  >
    <el-icon :size="18"><Phone /></el-icon>
  </button>
</template>

<style scoped>
.voice-call-btn {
  box-sizing: border-box;
  width: 36px;
  height: 36px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: #0e8f82;
  color: #fff;
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(11, 110, 100, 0.18);
  transition: background 0.15s ease, transform 0.15s ease, opacity 0.15s ease;
}

.voice-call-btn:hover:not(:disabled) {
  background: #0b6e64;
}

.voice-call-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.voice-call-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
