<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  text: string
}>()

const image = ref('')

function escapeXml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function build() {
  const text = props.text.trim()
  if (!text) {
    image.value = ''
    return
  }
  const width = window.innerWidth || 360
  const compact = width < 420
  const tile = Math.max(compact ? 132 : 172, text.length * (compact ? 15 : 18) + 44)
  const fs = compact ? 14 : 16
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${tile}" height="${tile}">` +
    `<text x="50%" y="50%" transform="rotate(-45 ${tile / 2} ${tile / 2})" ` +
    `font-size="${fs}" font-family="PingFang SC, Microsoft YaHei, sans-serif" ` +
    `font-weight="700" text-anchor="middle" dominant-baseline="middle" ` +
    `fill="#222" stroke="#ffffff" stroke-width="2.6" paint-order="stroke" ` +
    `stroke-linejoin="round">${escapeXml(text)}</text></svg>`
  image.value = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`
}

onMounted(() => {
  build()
  window.addEventListener('resize', build, { passive: true })
})
onBeforeUnmount(() => window.removeEventListener('resize', build))
watch(() => props.text, build)
</script>

<template>
  <div v-if="image" class="watermark" :style="{ backgroundImage: image }" aria-hidden="true" />
</template>

<style scoped>
.watermark {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-repeat: repeat;
  opacity: 0.13;
  z-index: 0;
}
</style>
