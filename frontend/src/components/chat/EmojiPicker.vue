<script setup lang="ts">
const emojis = [
  '😀', '😁', '😂', '🤣', '😊', '😍', '😘', '😉',
  '🙂', '🤗', '🤩', '🤔', '😮', '😢', '😭', '😡',
  '👍', '👎', '👏', '🙏', '👌', '🙌', '💪', '👋',
  '❤️', '💕', '🔥', '⭐', '🎉', '✅', '❌', '💯',
  '🌸', '🍀', '☀️', '🌙', '☕', '🎂', '🎁', '📌',
]

const emit = defineEmits<{
  pick: [emoji: string]
}>()
</script>

<template>
  <div class="emoji-grid">
    <button
      v-for="item in emojis"
      :key="item"
      type="button"
      class="emoji-btn"
      @click="emit('pick', item)"
    >
      {{ item }}
    </button>
  </div>
</template>

<style scoped>
.emoji-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(36px, 1fr));
  gap: 2px;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
  padding: 0;
}

.emoji-btn {
  appearance: none;
  border: 0;
  background: transparent;
  border-radius: 8px;
  height: 32px;
  cursor: pointer;
  font-size: 18px;
  line-height: 1;
  min-width: 0;
  overflow: hidden;
}

.emoji-btn:hover {
  background: var(--hz-mint);
}
</style>
