<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { ChatDotRound, Document, Picture, VideoCamera } from '@element-plus/icons-vue'
import VoiceCallButton from '@/components/chat/VoiceCallButton.vue'
import EmojiPicker from '@/components/chat/EmojiPicker.vue'
import { fileLinkContent, fileNameFromUrl, isHttpUrl } from '@/utils/chat'
import { imageFileFromClipboard } from '@/utils/clipboardImage'
import type { MessageType } from '@/types'

const props = withDefaults(defineProps<{
  disabled?: boolean
  sending?: boolean
  placeholder?: string
  allowFileLink?: boolean
  allowPasteImage?: boolean
  showVoiceCall?: boolean
}>(), {
  placeholder: '输入消息，Enter 发送，Shift+Enter 换行',
  allowFileLink: false,
  allowPasteImage: false,
  showVoiceCall: false,
})

const emit = defineEmits<{
  send: [payload: { type: MessageType; content: string }]
  upload: [file: File, kind: 'image' | 'video' | 'file']
  voiceCall: []
}>()

const text = ref('')
const emojiOpen = ref(false)
const imageInput = ref<HTMLInputElement>()
const videoInput = ref<HTMLInputElement>()
const fileInput = ref<HTMLInputElement>()

const FILE_MAX = 200 * 1024 * 1024
const FILE_ACCEPT = '.apk,.xapk,.apks,.aab,.ipa,.zip,.rar,.7z,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv'

function submitText() {
  const content = text.value.trim()
  if (!content || props.disabled || props.sending) return
  emit('send', { type: 'text', content })
  text.value = ''
  emojiOpen.value = false
}

function onEmoji(emoji: string) {
  if (props.disabled) return
  emit('send', { type: 'emoji', content: emoji })
}

function pick(kind: 'image' | 'video' | 'file') {
  if (kind === 'image') imageInput.value?.click()
  else if (kind === 'video') videoInput.value?.click()
  else fileInput.value?.click()
}

function onFile(event: Event, kind: 'image' | 'video' | 'file') {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const max = kind === 'image' ? 10 * 1024 * 1024 : FILE_MAX
  if (file.size > max) {
    ElMessage.warning(kind === 'image' ? '图片不能超过 10MB' : kind === 'video' ? '视频不能超过 200MB' : '附件不能超过 200MB')
    return
  }
  emit('upload', file, kind)
}

const linkOpen = ref(false)
const fileUrl = ref('')
const fileName = ref('')

function onFileCommand(command: string | number | object) {
  if (props.disabled) return
  if (command === 'upload') {
    linkOpen.value = false
    pick('file')
    return
  }
  if (command === 'link') {
    emojiOpen.value = false
    linkOpen.value = true
    if (!fileName.value && isHttpUrl(fileUrl.value)) {
      fileName.value = fileNameFromUrl(fileUrl.value)
    }
  }
}

function closeLinkPanel() {
  linkOpen.value = false
}

function submitFileLink() {
  const url = fileUrl.value.trim()
  if (props.disabled || props.sending) return
  if (!url) {
    ElMessage.warning('请填写文件链接')
    return
  }
  if (!isHttpUrl(url)) {
    ElMessage.warning('请填写可下载的 http 或 https 链接')
    return
  }
  emit('send', { type: 'file', content: fileLinkContent(url, fileName.value) })
  fileUrl.value = ''
  fileName.value = ''
  linkOpen.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    submitText()
  }
}

function emitImage(file: File) {
  if (file.size > 10 * 1024 * 1024) {
    ElMessage.warning('图片不能超过 10MB')
    return
  }
  emit('upload', file, 'image')
}

function onPaste(event: ClipboardEvent) {
  if (!props.allowPasteImage || props.disabled || props.sending) return
  const file = imageFileFromClipboard(event)
  if (!file) return
  event.preventDefault()
  emitImage(file)
}
</script>

<template>
  <div class="composer" @paste="onPaste">
    <div v-if="emojiOpen && !disabled" class="emoji-dock">
      <EmojiPicker @pick="onEmoji" />
    </div>
    <div v-if="linkOpen && allowFileLink && !disabled" class="link-dock">
      <div class="link-head">填写文件链接发送，访客可直接下载</div>
      <el-input v-model="fileUrl" maxlength="2000" placeholder="文件的 http 或 https 地址" :disabled="sending" />
      <el-input v-model="fileName" maxlength="255" placeholder="文件名，不填则使用链接最后一段" :disabled="sending" />
      <div class="link-actions">
        <el-button @click="closeLinkPanel">取消</el-button>
        <el-button type="primary" :loading="sending" :disabled="!fileUrl.trim()" @click="submitFileLink">发送文件</el-button>
      </div>
    </div>
    <div class="tools">
      <span class="hit">
        <el-button :disabled="disabled" circle text :class="{ on: emojiOpen }" @click="emojiOpen = !emojiOpen; linkOpen = false">
          <el-icon><ChatDotRound /></el-icon>
        </el-button>
      </span>
      <span class="hit">
        <el-button :disabled="disabled" circle text @click="pick('image')">
          <el-icon><Picture /></el-icon>
        </el-button>
      </span>
      <span class="hit">
        <el-button :disabled="disabled" circle text @click="pick('video')">
          <el-icon><VideoCamera /></el-icon>
        </el-button>
      </span>
      <span v-if="allowFileLink" class="hit">
        <el-dropdown trigger="click" :disabled="disabled" @command="onFileCommand">
          <el-button :disabled="disabled" circle text title="发送附件" :class="{ on: linkOpen }">
            <el-icon><Document /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="upload">上传本地文件</el-dropdown-item>
              <el-dropdown-item command="link">填写文件链接</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </span>
      <span v-else class="hit">
        <el-button :disabled="disabled" circle text title="发送附件" @click="pick('file')">
          <el-icon><Document /></el-icon>
        </el-button>
      </span>
      <span v-if="showVoiceCall" class="hit voice-hit">
        <VoiceCallButton :disabled="disabled" @click="emit('voiceCall')" />
      </span>
      <input
        ref="imageInput"
        type="file"
        accept="image/*"
        hidden
        @change="onFile($event, 'image')"
      >
      <input
        ref="videoInput"
        type="file"
        accept="video/*"
        hidden
        @change="onFile($event, 'video')"
      >
      <input
        ref="fileInput"
        type="file"
        :accept="FILE_ACCEPT"
        hidden
        @change="onFile($event, 'file')"
      >
    </div>
    <div class="box">
      <el-input
        v-model="text"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 5 }"
        maxlength="2000"
        :disabled="disabled"
        :placeholder="placeholder"
        @keydown="onKeydown"
        @paste="onPaste"
      />
      <el-button class="send" type="primary" :disabled="disabled || !text.trim()" :loading="sending" @click="submitText">
        发送
      </el-button>
    </div>
  </div>
</template>

<style scoped>
.composer {
  border-top: 1px solid var(--hz-line);
  padding: 10px 14px 12px;
  background: #fff;
}

.emoji-dock {
  width: 100%;
  max-height: 200px;
  overflow: auto;
  margin-bottom: 8px;
  padding: 6px;
  border: 1px solid var(--hz-line);
  border-radius: 10px;
  background: #fbfdfc;
  box-sizing: border-box;
}

.tools {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-bottom: 6px;
}

.hit {
  width: 44px;
  height: 44px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.hit :deep(.el-button),
.hit :deep(.el-button.is-circle),
.hit :deep(.el-button.is-text) {
  --el-button-size: 44px;
  box-sizing: border-box;
  width: 44px !important;
  height: 44px !important;
  min-width: 44px !important;
  min-height: 44px !important;
  padding: 0 !important;
  margin: 0 !important;
  border: 0 !important;
  font-size: 22px;
}

.send {
  --el-button-size: 44px;
  box-sizing: border-box;
  height: 44px !important;
  min-height: 44px !important;
  min-width: 64px;
  padding: 0 18px !important;
  border-width: 0 !important;
  font-size: 16px;
}

.tools .on {
  color: var(--hz-primary);
  background: var(--hz-mint);
}

.voice-hit :deep(.voice-call-btn) {
  width: 36px;
  height: 36px;
}

.link-dock {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 8px;
  padding: 10px 12px;
  border: 1px solid var(--hz-line);
  border-radius: 10px;
  background: #fbfdfc;
  box-sizing: border-box;
}

.link-head {
  font-size: 13px;
  color: var(--hz-muted);
  line-height: 1.5;
}

.link-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.box {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.box :deep(.el-textarea) {
  flex: 1;
}
</style>
