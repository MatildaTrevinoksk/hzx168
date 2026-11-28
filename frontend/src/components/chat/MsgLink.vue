<script setup lang="ts">
import { onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import { copyText, openCopyFallback } from '@/utils/chat'

const props = defineProps<{
  href: string
  text: string
}>()

const LONG_PRESS_MS = 480
const MOVE_CANCEL_PX = 10

let timer: ReturnType<typeof setTimeout> | null = null
let startX = 0
let startY = 0
let suppressClick = false
let lastPointerType = 'mouse'

function clearTimer() {
  if (timer != null) {
    clearTimeout(timer)
    timer = null
  }
}

async function copyLink() {
  try {
    await copyText(props.href)
    ElMessage.success('链接已复制')
  } catch {
    openCopyFallback(props.href)
  }
}

function copyFromLongPress() {
  suppressClick = true
  clearTimer()
  void copyLink()
}

function onPointerDown(event: PointerEvent) {
  lastPointerType = event.pointerType
  if (event.pointerType === 'mouse' && event.button !== 0) return
  suppressClick = false
  startX = event.clientX
  startY = event.clientY
  clearTimer()
  timer = setTimeout(() => {
    timer = null
    copyFromLongPress()
  }, LONG_PRESS_MS)
}

function onPointerMove(event: PointerEvent) {
  if (timer == null) return
  if (Math.hypot(event.clientX - startX, event.clientY - startY) > MOVE_CANCEL_PX) {
    clearTimer()
  }
}

function onPointerEnd() {
  clearTimer()
}

function onClick(event: MouseEvent) {
  if (suppressClick) {
    event.preventDefault()
    suppressClick = false
  }
}

function onContextMenu(event: Event) {
  if (lastPointerType === 'mouse' && !suppressClick) return
  event.preventDefault()
  if (timer != null || suppressClick) {
    if (timer != null) copyFromLongPress()
  }
}

onBeforeUnmount(clearTimer)
</script>

<template>
  <span class="msg-link-wrap">
    <a
      class="msg-link"
      :href="href"
      target="_blank"
      rel="noopener noreferrer"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerEnd"
      @pointercancel="onPointerEnd"
      @click="onClick"
      @contextmenu="onContextMenu"
    >{{ text }}</a>
    <button type="button" class="msg-link-copy" aria-label="复制链接" @click.prevent.stop="copyLink" @pointerdown.stop>复制</button>
  </span>
</template>

<style scoped>
.msg-link-wrap {
  display: inline;
  -webkit-touch-callout: none;
}

.msg-link {
  color: #1677ff;
  text-decoration: underline;
  word-break: break-all;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
}

.msg-link:hover {
  color: #4096ff;
}

.msg-link-copy {
  display: inline-block;
  margin-left: 4px;
  padding: 4px 8px;
  min-height: 32px;
  border: 0;
  border-radius: 4px;
  background: none;
  color: #1677ff;
  font: inherit;
  font-size: 0.85em;
  line-height: 1.4;
  text-decoration: none;
  cursor: pointer;
  vertical-align: middle;
  white-space: nowrap;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  -webkit-touch-callout: none;
  user-select: none;
}

.msg-link-copy:hover {
  color: #4096ff;
  text-decoration: underline;
}
</style>
