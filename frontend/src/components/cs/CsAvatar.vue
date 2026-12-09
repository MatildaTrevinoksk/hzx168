<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { initialOf, resolveMediaUrl } from '@/utils/chat'

const props = withDefaults(
  defineProps<{
    src?: string
    thumb?: string
    name?: string
    size?: number
    square?: boolean
    inverse?: boolean
  }>(),
  { size: 40, square: false, inverse: false, src: '', thumb: '', name: '' },
)

const loaded = ref(false)
const failed = ref(false)

const displaySrc = computed(() => resolveMediaUrl(props.thumb || props.src || ''))
const mark = computed(() => initialOf(props.name || '') || '客')
const boxStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  fontSize: `${Math.max(12, Math.round(props.size * 0.38))}px`,
}))

const imgEl = ref<HTMLImageElement | null>(null)

function syncLoaded() {
  const img = imgEl.value
  if (img && img.complete && img.naturalWidth > 0) {
    loaded.value = true
    failed.value = false
  }
}

watch(displaySrc, async () => {
  loaded.value = false
  failed.value = false
  await nextTick()
  syncLoaded()
})
onMounted(syncLoaded)
</script>

<template>
  <span
    class="cs-avatar"
    :class="{ square, inverse, ready: loaded && !failed }"
    :style="boxStyle"
    aria-hidden="true"
  >
    <span class="mark">{{ mark }}</span>
    <img v-if="displaySrc && !failed" ref="imgEl" :key="displaySrc" :src="displaySrc" alt="" @load="loaded = true" @error="failed = true" />
  </span>
</template>

<style scoped>
.cs-avatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  overflow: hidden;
  border-radius: 50%;
  background: #dceeea;
  color: var(--hz-primary-deep, #0b6e64);
  font-weight: 700;
  line-height: 1;
  vertical-align: middle;
}

.cs-avatar.square {
  border-radius: 10px;
}

.cs-avatar.inverse {
  background: rgba(255, 255, 255, 0.16);
  color: #e8f7f4;
}

.mark {
  position: relative;
  z-index: 0;
}

.cs-avatar img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.cs-avatar.ready img {
  opacity: 1;
}
</style>
