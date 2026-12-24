<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { UploadRequestOptions } from 'element-plus'
import { ElMessage } from 'element-plus'
import { initialOf, resolveMediaUrl } from '@/utils/chat'

const props = defineProps<{
  splashEnabled: boolean
  splashAvatar: string
  splashAvatarThumb?: string
  splashWatermark: string
  saving?: boolean
  upload: (file: File) => Promise<string>
  save: (payload: {
    splashEnabled?: boolean
    splashAvatar?: string
    splashWatermark?: string
  }) => Promise<void>
}>()

const enabled = ref(props.splashEnabled !== false)
const avatar = ref(props.splashAvatar || '')
const watermark = ref(props.splashWatermark || '')
const uploading = ref(false)
const previewReady = ref(false)
const previewSrc = computed(() => {
  const src = avatar.value === props.splashAvatar ? (props.splashAvatarThumb || avatar.value) : avatar.value
  return resolveMediaUrl(src || '')
})
watch(previewSrc, () => { previewReady.value = false })

watch(
  () => [props.splashEnabled, props.splashAvatar, props.splashWatermark] as const,
  () => {
    enabled.value = props.splashEnabled !== false
    avatar.value = props.splashAvatar || ''
    watermark.value = props.splashWatermark || ''
  },
)

async function persist(
  payload: { splashEnabled?: boolean; splashAvatar?: string; splashWatermark?: string },
) {
  try {
    await props.save(payload)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
    throw error
  }
}

async function onToggle(value: string | number | boolean) {
  const next = Boolean(value)
  const prev = enabled.value
  enabled.value = next
  try {
    await persist({ splashEnabled: next })
  } catch {
    enabled.value = prev
  }
}

async function httpUpload(options: UploadRequestOptions) {
  uploading.value = true
  try {
    const file = options.file as File
    if (file.size > 10 * 1024 * 1024) {
      ElMessage.warning('图片不能超过 10MB')
      return
    }
    const url = await props.upload(file)
    avatar.value = url
    options.onSuccess(url)
    await persist({ splashAvatar: url })
    ElMessage.success('开屏头像已更新')
  } catch (error) {
    const message = error instanceof Error ? error.message : '上传失败'
    ElMessage.error(message)
  } finally {
    uploading.value = false
  }
}

async function onWatermarkBlur() {
  const next = watermark.value.trim()
  if (next === (props.splashWatermark || '')) return
  if (next.length > 32) {
    ElMessage.warning('水印文字需不超过 32 字')
    return
  }
  try {
    await persist({ splashWatermark: next })
    ElMessage.success('水印文字已更新')
  } catch {
    watermark.value = props.splashWatermark || ''
  }
}
</script>

<template>
  <el-card shadow="never" class="splash-card">
    <div class="head">
      <div>
        <h3>开屏动画与水印</h3>
        <p>访客打开对话链接时先播放开屏，聊天页铺满可配置的斜向水印。</p>
      </div>
      <div class="switch">
        <el-switch :model-value="enabled" :disabled="saving" :loading="saving" @change="onToggle" />
        <span>{{ enabled ? '已开启' : '已关闭' }}</span>
      </div>
    </div>
    <div class="fields">
      <div class="avatar-field">
        <div class="preview">
          <span v-if="avatar && !previewReady" class="preview-mark">{{ initialOf(watermark || '客') }}</span>
          <el-image
            v-if="previewSrc"
            :src="previewSrc"
            fit="cover"
            :preview-src-list="[previewSrc]"
            preview-teleported
            hide-on-click-modal
            class="preview-el-img"
            :class="{ ready: previewReady }"
            @load="previewReady = true"
            @error="previewReady = false"
          />
          <svg v-else viewBox="0 0 64 64" width="36" height="36" aria-hidden="true">
            <circle cx="32" cy="32" r="24" fill="#d8efe9" />
            <g fill="#7ec9bb">
              <path d="M32 16l2.1 11.7L46 30l-11.9 2.3L32 44l-2.1-11.7L18 30l11.9-2.3Z" />
              <path d="M44 18l1.1 5.2L50.4 24 45.1 25.2 44 30.6l-1.1-5.4L37.6 24l5.3-0.8Z" />
              <path d="M20 38l1 4.6L25.6 43.6 21 44.7 20 49.4l-1-4.7L14.4 43.6 19 42.6Z" />
            </g>
          </svg>
        </div>
        <div class="avatar-meta">
          <label>开屏头像</label>
          <el-upload :show-file-list="false" accept="image/*" :http-request="httpUpload" :disabled="saving || uploading">
            <el-button :loading="uploading">上传头像</el-button>
          </el-upload>
        </div>
      </div>
      <div class="watermark-field">
        <label>水印文字</label>
        <el-input
          v-model="watermark"
          maxlength="32"
          show-word-limit
          placeholder="用于聊天页斜向水印"
          :disabled="saving"
          @blur="onWatermarkBlur"
        />
      </div>
    </div>
  </el-card>
</template>

<style scoped>
.splash-card {
  border: 1px solid var(--hz-line);
  border-radius: 16px;
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

h3 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 700;
}

p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
  line-height: 1.6;
}

.switch {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  color: var(--hz-muted);
  font-size: 13px;
  padding-top: 2px;
}

.fields {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 20px 24px;
}

.avatar-field {
  display: flex;
  align-items: center;
  gap: 12px;
}

.preview {
  position: relative;
  width: 64px;
  height: 64px;
  border-radius: 16px;
  background: #e8f7f4;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex: none;
}

.preview-mark {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #0b6e64;
  font-weight: 700;
  font-size: 22px;
}

.preview img, .preview .preview-el-img { cursor: pointer;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity 0.18s ease;
}

.preview img.ready, .preview .preview-el-img.ready {
  opacity: 1;
}

.avatar-meta,
.watermark-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

label {
  font-size: 13px;
  color: var(--hz-ink);
}

.watermark-field {
  flex: 1;
  min-width: 220px;
  max-width: 420px;
}

@media (max-width: 800px) {
  .head {
    flex-direction: column;
  }
}
</style>
