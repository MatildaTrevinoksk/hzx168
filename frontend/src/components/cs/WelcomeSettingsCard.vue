<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { UploadRequestOptions } from 'element-plus'
import { ElMessage } from 'element-plus'
import CsAvatar from '@/components/cs/CsAvatar.vue'
import type { WelcomeFields } from '@/types'

const props = defineProps<{
  welcomeText: string
  welcomeImage: string
  welcomeAvatar?: string
  welcomeAvatarThumb?: string
  fallbackAvatar?: string
  fallbackAvatarThumb?: string
  fallbackName?: string
  saving?: boolean
  upload: (file: File) => Promise<string>
  save: (payload: WelcomeFields) => Promise<void>
}>()

const text = ref(props.welcomeText || '')
const image = ref(props.welcomeImage || '')
const avatar = ref(props.welcomeAvatar || '')
const uploading = ref(false)
const uploadingAvatar = ref(false)
const savingText = ref(false)

const avatarThumb = computed(() => {
  if (avatar.value && avatar.value === (props.welcomeAvatar || '')) return props.welcomeAvatarThumb || ''
  return ''
})
const previewAvatar = computed(() => avatar.value || props.fallbackAvatar || '')
const previewThumb = computed(() => (avatar.value ? avatarThumb.value : (props.fallbackAvatarThumb || '')))

watch(
  () => [props.welcomeText, props.welcomeImage, props.welcomeAvatar] as const,
  () => {
    text.value = props.welcomeText || ''
    image.value = props.welcomeImage || ''
    avatar.value = props.welcomeAvatar || ''
  },
)

async function persist(payload: WelcomeFields) {
  await props.save(payload)
}

async function saveText() {
  const next = text.value.trim()
  if (next === (props.welcomeText || '')) {
    ElMessage.success(next ? '欢迎语未改动' : '文字欢迎语已是空的，不会发送')
    return
  }
  if (next.length > 200) {
    ElMessage.warning('文字欢迎语需不超过 200 字')
    return
  }
  savingText.value = true
  try {
    await persist({ welcomeText: next })
    text.value = next
    ElMessage.success(next ? '文字欢迎语已保存' : '已清空，不再发送文字欢迎语')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
    text.value = props.welcomeText || ''
  } finally {
    savingText.value = false
  }
}

async function clearText() {
  text.value = ''
  await saveText()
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
    image.value = url
    options.onSuccess(url)
    await persist({ welcomeImage: url })
    ElMessage.success('图片欢迎语已更新')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '上传失败')
  } finally {
    uploading.value = false
  }
}

async function httpUploadAvatar(options: UploadRequestOptions) {
  uploadingAvatar.value = true
  try {
    const file = options.file as File
    if (file.size > 10 * 1024 * 1024) {
      ElMessage.warning('图片不能超过 10MB')
      return
    }
    const url = await props.upload(file)
    avatar.value = url
    options.onSuccess(url)
    await persist({ welcomeAvatar: url })
    ElMessage.success('对话卡片头像已更新')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '上传失败')
  } finally {
    uploadingAvatar.value = false
  }
}

async function clearAvatar() {
  if (!avatar.value && !props.welcomeAvatar) {
    ElMessage.success('未设置对话卡片头像，将使用对外头像')
    return
  }
  const prev = avatar.value
  avatar.value = ''
  try {
    await persist({ welcomeAvatar: '' })
    ElMessage.success('已清空，将使用对外头像')
  } catch (error) {
    avatar.value = prev
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  }
}

async function clearImage() {
  if (!image.value && !props.welcomeImage) {
    ElMessage.success('图片欢迎语已是空的，不会发送')
    return
  }
  const prev = image.value
  image.value = ''
  try {
    await persist({ welcomeImage: '' })
    ElMessage.success('已清空，不再发送图片欢迎语')
  } catch (error) {
    image.value = prev
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  }
}
</script>

<template>
  <el-card shadow="never" class="welcome-card">
    <div class="head">
      <div>
        <h3>欢迎语</h3>
        <p>访客新开会话时自动发送。同时设置图片和文字时，会作为一条消息展示：图片在上，文字在下。留空或清空则不发送对应内容。</p>
      </div>
    </div>
    <div class="fields">
      <div class="avatar-field">
        <label>对话卡片头像</label>
        <p class="hint">显示在访客页「您正在与谁沟通」卡片上，可与对外头像分开设置。未设置时使用对外头像。</p>
        <div class="image-row">
          <CsAvatar :size="56" :src="previewAvatar" :thumb="previewThumb" :name="fallbackName || '客'" />
          <div class="image-actions">
            <el-upload :show-file-list="false" accept="image/*" :http-request="httpUploadAvatar" :disabled="saving || uploadingAvatar">
              <el-button :loading="uploadingAvatar">上传头像</el-button>
            </el-upload>
            <el-button :disabled="saving || uploadingAvatar || !avatar" @click="clearAvatar">清空</el-button>
          </div>
        </div>
      </div>
      <div class="text-field">
        <label>文字欢迎语</label>
        <el-input
          v-model="text"
          type="textarea"
          :autosize="{ minRows: 3, maxRows: 6 }"
          maxlength="200"
          show-word-limit
          placeholder="留空则不发送文字欢迎语"
          :disabled="saving || savingText"
        />
        <div class="actions">
          <el-button type="primary" :loading="saving || savingText" @click="saveText">保存文字</el-button>
          <el-button :disabled="saving || savingText || !text" @click="clearText">清空</el-button>
        </div>
      </div>
      <div class="image-field">
        <label>图片欢迎语</label>
        <div class="image-row">
          <div class="preview">
            <el-image
              v-if="image"
              :src="image"
              fit="cover"
              :preview-src-list="[image]"
              preview-teleported
              hide-on-click-modal
              class="preview-el-img"
            />
            <span v-else>未设置</span>
          </div>
          <div class="image-actions">
            <el-upload :show-file-list="false" accept="image/*" :http-request="httpUpload" :disabled="saving || uploading">
              <el-button :loading="uploading">上传图片</el-button>
            </el-upload>
            <el-button :disabled="saving || uploading || !image" @click="clearImage">清空</el-button>
          </div>
        </div>
      </div>
    </div>
  </el-card>
</template>

<style scoped>
.welcome-card {
  border: 1px solid var(--hz-line);
  border-radius: 16px;
}

.head {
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

.fields {
  display: flex;
  flex-direction: column;
  gap: 20px;
  max-width: 560px;
}

.text-field,
.image-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

label {
  font-size: 13px;
  color: var(--hz-ink);
}

.hint {
  margin: -2px 0 0;
  font-size: 12px;
}

.actions,
.image-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.image-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.preview {
  width: 96px;
  height: 96px;
  border-radius: 12px;
  background: #e8f7f4;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex: none;
  color: var(--hz-muted);
  font-size: 12px;
}

.preview img,
.preview .preview-el-img,
.preview :deep(.el-image__inner) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  cursor: pointer;
}
</style>
