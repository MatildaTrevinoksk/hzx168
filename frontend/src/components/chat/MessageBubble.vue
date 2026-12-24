<script setup lang="ts">
import { ref } from 'vue'
import { Document, Picture, VideoPlay } from '@element-plus/icons-vue'
import type { ChatMessage } from '@/types'
import CsAvatar from '@/components/cs/CsAvatar.vue'
import MsgLink from '@/components/chat/MsgLink.vue'
import { formatClock, formatFileSize, formatReadAt, linkSegments, resolveMediaUrl } from '@/utils/chat'

const props = defineProps<{
  message: ChatMessage
  mode: 'staff' | 'visitor'
  skin?: 'default' | 'official'
  agentName?: string
  agentAvatar?: string
  agentAvatarThumb?: string
  caption?: string
}>()

const emit = defineEmits<{
  recall: [message: ChatMessage]
}>()

function isMine(message: ChatMessage) {
  if (props.mode === 'visitor') return message.senderType === 'visitor'
  return message.senderType !== 'visitor'
}

function isOfficial() {
  return props.skin === 'official'
}

function showAgent() {
  return isOfficial() && props.mode === 'visitor' && !isMine(props.message)
}

function comboCaption() {
  if (props.caption) return props.caption
  if (props.message.type === 'image_text') return (props.message.text || '').trim()
  return ''
}

function showMeta(message: ChatMessage) {
  if (isOfficial()) return message.type === 'image' || message.type === 'image_text' || message.type === 'video' || message.type === 'file'
  return true
}

function readLabel(message: ChatMessage) {
  if (props.mode !== 'staff' || message.senderType === 'visitor' || message.recalled) return ''
  return message.visitorReadAt ? `已读 ${formatReadAt(message.visitorReadAt)}` : '未读'
}

function mediaSrc(message: ChatMessage) {
  return resolveMediaUrl(message.original || message.content)
}

function mediaThumb(message: ChatMessage) {
  return resolveMediaUrl(message.thumb || message.content)
}

const previewImageRef = ref<{ showPreview?: () => void } | null>(null)

function openImagePreview() {
  if (previewImageRef.value?.showPreview) {
    previewImageRef.value.showPreview()
  }
}

function fileName(message: ChatMessage) {
  if (message.type === 'file' && message.fileName) return message.fileName
  const raw = (message.content || '').split('?')[0]
  const part = decodeURIComponent(raw.split('/').pop() || '')
  if (message.type === 'file') return part || '附件'
  const extMatch = part.match(/\.(jpe?g|png|gif|webp|bmp|mp4|mov|webm|mkv|avi)$/i)
  const ext = extMatch ? extMatch[0].toLowerCase() : message.type === 'video' ? '.mp4' : '.jpg'
  const kind = message.type === 'video' ? '视频' : '图片'
  return `${kind} ${formatClock(message.createdAt)}${ext}`
}
</script>

<template>
  <div class="row" :class="{ mine: isMine(message), recalled: message.recalled, official: isOfficial() }">
    <div v-if="showAgent()" class="agent-avatar" aria-hidden="true">
      <CsAvatar :size="36" :src="agentAvatar" :thumb="agentAvatarThumb" :name="agentName" />
    </div>
    <div class="bubble-wrap">
      <div class="bubble" :class="message.type">
        <template v-if="message.recalled">
          <span class="recall-tag">已撤回</span>
          <span v-if="message.type === 'text' || message.type === 'emoji'" class="recall-text">{{ message.content }}</span>
        </template>
        <template v-else-if="message.type === 'text'">
          <span class="text">
            <template v-for="(part, index) in linkSegments(message.content)" :key="index">
              <MsgLink v-if="part.href" :href="part.href" :text="part.text" />
              <template v-else>{{ part.text }}</template>
            </template>
          </span>
        </template>
        <template v-else-if="message.type === 'emoji'">
          <span class="emoji">{{ message.content }}</span>
        </template>
        <div v-else-if="message.type === 'image' || message.type === 'image_text'" class="attach" :class="{ combo: !!comboCaption() }">
          <el-image
            ref="previewImageRef"
            :src="mediaThumb(message)"
            :fit="comboCaption() ? 'contain' : 'cover'"
            class="thumb"
            :preview-src-list="[mediaSrc(message)]"
            preview-teleported
            hide-on-click-modal
          >
            <template #placeholder>
              <div class="thumb-fallback" @click="openImagePreview"></div>
            </template>
            <template #error>
              <div class="thumb-fallback" @click="openImagePreview">
                <el-icon><Picture /></el-icon>
              </div>
            </template>
          </el-image>
          <p v-if="comboCaption()" class="caption">
            <template v-for="(part, index) in linkSegments(comboCaption())" :key="index">
              <MsgLink v-if="part.href" :href="part.href" :text="part.text" />
              <template v-else>{{ part.text }}</template>
            </template>
          </p>
          <div v-else class="attach-meta clickable" role="button" tabindex="0" @click="openImagePreview" @keydown.enter.prevent="openImagePreview">
            <strong>图片</strong>
            <span>{{ fileName(message) }}</span>
            <em>点击预览</em>
          </div>
        </div>
        <div v-else-if="message.type === 'video'" class="attach">
          <div class="thumb video-thumb">
            <video :src="mediaSrc(message)" preload="metadata" />
            <el-icon class="play"><VideoPlay /></el-icon>
          </div>
          <div class="attach-meta">
            <strong>视频</strong>
            <span>{{ fileName(message) }}</span>
            <video class="player" :src="mediaSrc(message)" controls preload="metadata" />
          </div>
        </div>
        <div v-else-if="message.type === 'file'" class="attach">
          <div class="thumb-fallback">
            <el-icon><Document /></el-icon>
          </div>
          <div class="attach-meta">
            <strong>附件</strong>
            <span>{{ fileName(message) }}</span>
            <span v-if="message.fileSize">{{ formatFileSize(message.fileSize) }}</span>
            <a class="file-link" :href="mediaSrc(message)" target="_blank" rel="noopener" :download="fileName(message)">下载</a>
          </div>
        </div>
        <div v-else class="attach">
          <div class="thumb-fallback">
            <el-icon><Document /></el-icon>
          </div>
          <div class="attach-meta">
            <strong>附件</strong>
            <span>{{ message.content }}</span>
          </div>
        </div>
      </div>
      <div v-if="showMeta(message)" class="meta">
        <span>{{ formatClock(message.createdAt) }}</span>
        <span v-if="readLabel(message)" class="read" :class="{ on: !!message.visitorReadAt }">
          {{ readLabel(message) }}
        </span>
        <el-button
          v-if="mode === 'staff' && !message.recalled"
          link
          type="primary"
          class="recall-btn"
          @click="emit('recall', message)"
        >
          撤回
        </el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  margin: 0 0 12px;
}

.row.mine {
  justify-content: flex-end;
}

.bubble-wrap {
  max-width: min(76%, 440px);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.row.mine .bubble-wrap {
  align-items: flex-end;
}

.bubble {
  padding: 8px 12px;
  border-radius: 4px 10px 10px 10px;
  background: #fff;
  color: var(--hz-ink);
  border: 1px solid var(--hz-line);
  word-break: break-word;
  line-height: 1.55;
  font-size: 14px;
}

.row.mine .bubble {
  background: #eef7f5;
  border-color: #d7ebe7;
  border-radius: 10px 4px 10px 10px;
}

.row.recalled .bubble {
  background: #f7f8f8;
  color: var(--hz-muted);
  border-style: dashed;
}

.text {
  white-space: pre-wrap;
}

.emoji {
  font-size: 26px;
  line-height: 1.2;
}

.attach {
  display: flex;
  gap: 12px;
  align-items: stretch;
  min-width: 260px;
  padding: 4px;
}

.thumb {
  width: 120px;
  height: 90px;
  border-radius: 8px;
  overflow: hidden;
  background: #edf3f2;
  flex: none;
  border: 1px solid var(--hz-line);
}

.thumb :deep(img),
.thumb video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.video-thumb {
  position: relative;
}

.video-thumb video {
  pointer-events: none;
}

.play {
  position: absolute;
  inset: 0;
  margin: auto;
  font-size: 22px;
  color: #fff;
  filter: drop-shadow(0 1px 4px rgba(0, 0, 0, 0.35));
}

.thumb-fallback {
  width: 120px;
  height: 90px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #edf3f2;
  color: var(--hz-primary);
  flex: none;
}

.attach-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
}

.attach-meta.clickable {
  cursor: pointer;
}

.attach-meta.clickable em {
  color: var(--hz-primary);
}

.thumb {
  cursor: pointer;
}

.attach-meta strong {
  font-size: 14px;
  font-weight: 600;
}

.attach-meta span {
  font-size: 13px;
  color: var(--hz-ink);
  word-break: break-all;
}

.attach-meta span,
.attach-meta em {
  font-size: 12px;
  color: var(--hz-muted);
  font-style: normal;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.player {
  display: block;
  width: 100%;
  max-width: 220px;
  margin-top: 6px;
  border-radius: 6px;
  background: #111;
}

.recall-tag {
  display: inline-block;
  margin-right: 6px;
  font-size: 12px;
  color: var(--hz-muted);
}

.recall-text {
  font-size: 13px;
  text-decoration: line-through;
}

.meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--hz-muted);
  min-height: 18px;
}

.read.on {
  color: var(--hz-primary);
}

.recall-btn {
  padding: 0;
  height: auto;
  font-size: 12px;
}

@media (max-width: 640px) {
  .bubble-wrap {
    max-width: 88%;
  }

  .attach {
    min-width: 0;
  }

  .bubble {
    font-size: 16px;
    padding: 10px 14px;
  }

  .row.official .bubble-wrap {
    max-width: min(86%, 100%);
  }

  .row.official .agent-avatar :deep(.cs-avatar) {
    width: 36px;
    height: 36px;
    font-size: 14px;
  }

  .row.official .thumb,
  .row.official .thumb-fallback {
    height: 168px;
  }

  .meta,
  .file-link {
    font-size: 13px;
  }
}

.row.official {
  align-items: flex-start;
  gap: 8px;
}

.agent-avatar {
  flex: none;
  margin-top: 2px;
}

.agent-avatar :deep(.cs-avatar) {
  background: #d7ebe6;
  color: var(--hz-primary-deep);
  font-weight: 600;
  font-size: 13px;
}

.row.official .bubble-wrap {
  max-width: min(78%, 420px);
}

.row.official .bubble {
  padding: 10px 14px;
  border-radius: 12px;
  border: 0;
  background: #fff;
  box-shadow: 0 1px 2px rgba(16, 48, 44, 0.06);
}

.row.official.mine .bubble {
  background: #0d7a70;
  color: #fff;
  border: 0;
  border-radius: 12px;
}

.row.official .bubble.image,
.row.official .bubble.image_text,
.row.official .bubble.video {
  padding: 0;
  overflow: hidden;
  background: #fff;
  box-shadow: 0 1px 2px rgba(16, 48, 44, 0.08);
}

.row.official .attach {
  flex-direction: column;
  gap: 0;
  min-width: 200px;
  max-width: 240px;
  padding: 0;
}

.row.official .thumb,
.row.official .thumb-fallback {
  width: 100%;
  height: 148px;
  border: 0;
  border-radius: 0;
}

.row.official .attach-meta {
  padding: 10px 12px 8px;
  gap: 2px;
}

.row.official .attach-meta strong,
.row.official .attach-meta span,
.row.official .attach-meta em {
  color: var(--hz-ink);
  white-space: normal;
}

.row.official .attach-meta span,
.row.official .attach-meta em {
  color: var(--hz-muted);
  font-size: 12px;
}

.row.official .meta {
  padding: 0 4px;
}

.row.official .player {
  margin-top: 6px;
  width: 100%;
  max-height: 180px;
}

.file-link {
  color: var(--hz-primary-deep);
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
}

.file-link:hover {
  text-decoration: underline;
}

.caption {
  margin: 0;
  padding: 10px 12px 12px;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.55;
}

.attach.combo,
.row.official .attach.combo {
  max-width: 280px;
}

.attach.combo .thumb,
.attach.combo .thumb-fallback,
.row.official .attach.combo .thumb,
.row.official .attach.combo .thumb-fallback {
  height: auto;
  min-height: 140px;
  max-height: 280px;
}

.attach.combo .thumb :deep(img) {
  height: auto;
  max-height: 280px;
  object-fit: contain;
}

.row.official .bubble.image:has(.caption) {
  background: #fff;
}

.row.official.mine .caption {
  color: var(--hz-ink);
}
</style>
