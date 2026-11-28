<script setup lang="ts">
import { ref, watch } from 'vue'
import type { FormInstance, FormRules, UploadRequestOptions } from 'element-plus'
import { ElMessage } from 'element-plus'
import { copyText } from '@/utils/chat'
import CsAvatar from '@/components/cs/CsAvatar.vue'
import ServiceHoursCard from '@/components/cs/ServiceHoursCard.vue'
import SplashSettingsCard from '@/components/cs/SplashSettingsCard.vue'
import WelcomeSettingsCard from '@/components/cs/WelcomeSettingsCard.vue'
import type { ServiceHoursFields, SplashFields, WelcomeFields } from '@/types'

const props = defineProps<{
  nickname: string
  avatar: string
  avatarThumb?: string
  chatUrl: string
  embedCode: string
  splashEnabled?: boolean
  splashAvatar?: string
  splashAvatarThumb?: string
  splashWatermark?: string
  serviceStart?: string
  serviceEnd?: string
  welcomeText?: string
  welcomeImage?: string
  welcomeAvatar?: string
  welcomeAvatarThumb?: string
  saving?: boolean
  upload: (file: File) => Promise<string>
  save: (payload: { csNickname?: string; csAvatar?: string } & SplashFields & ServiceHoursFields & WelcomeFields) => Promise<void>
  saveSplash?: (payload: SplashFields) => Promise<void>
  saveHours?: (payload: ServiceHoursFields) => Promise<void>
  saveWelcome?: (payload: WelcomeFields) => Promise<void>
}>()

const formRef = ref<FormInstance>()
const form = ref({
  csNickname: props.nickname,
  csAvatar: props.avatar,
})

watch(
  () => [props.nickname, props.avatar],
  () => {
    form.value = { csNickname: props.nickname, csAvatar: props.avatar }
  },
)

const rules: FormRules = {
  csNickname: [{ max: 32, message: '对外昵称需不超过 32 字', trigger: 'blur' }],
  csAvatar: [{ max: 500, message: '头像地址需不超过 500 字', trigger: 'blur' }],
}

async function onSave() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  await props.save({
    csNickname: form.value.csNickname.trim(),
    csAvatar: form.value.csAvatar.trim(),
  })
}

async function httpUpload(options: UploadRequestOptions) {
  try {
    const file = options.file as File
    const max = 10 * 1024 * 1024
    if (file.size > max) {
      ElMessage.warning('图片不能超过 10MB')
      return
    }
    const url = await props.upload(file)
    form.value.csAvatar = url
    options.onSuccess(url)
    ElMessage.success('头像已上传，请保存设置')
  } catch (error) {
    const message = error instanceof Error ? error.message : '上传失败'
    ElMessage.error(message)
  }
}

async function copy(value: string, label: string) {
  if (!value) return
  try {
    await copyText(value)
    ElMessage.success(`${label}已复制`)
  } catch {
    ElMessage.error('复制失败')
  }
}
</script>

<template>
  <div class="settings">
    <el-card shadow="never" class="card">
      <template #header>
        <div class="card-head">
          <div>
            <h3>对外资料</h3>
            <p>访客在对话页看到的昵称和头像</p>
          </div>
        </div>
      </template>
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top" style="max-width: 560px">
        <el-form-item label="头像预览">
          <div class="avatar-row">
            <CsAvatar :size="56" :src="form.csAvatar" :thumb="form.csAvatar === avatar ? avatarThumb : ''" :name="form.csNickname || '客'" />
            <el-upload :show-file-list="false" accept="image/*" :http-request="httpUpload">
              <el-button>上传头像</el-button>
            </el-upload>
          </div>
        </el-form-item>
        <el-form-item label="对外昵称" prop="csNickname">
          <el-input v-model="form.csNickname" maxlength="32" show-word-limit placeholder="访客看到的名称" />
        </el-form-item>
        <el-form-item label="头像地址" prop="csAvatar">
          <el-input v-model="form.csAvatar" maxlength="500" placeholder="可填写图片链接，或直接上传" />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="saving" @click="onSave">保存资料</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <ServiceHoursCard
      :service-start="serviceStart || '09:00'"
      :service-end="serviceEnd || '21:00'"
      :saving="saving"
      :save="saveHours || save"
    />

    <WelcomeSettingsCard
      v-if="saveWelcome || save"
      :welcome-text="welcomeText || ''"
      :welcome-image="welcomeImage || ''"
      :welcome-avatar="welcomeAvatar || ''"
      :welcome-avatar-thumb="welcomeAvatarThumb || ''"
      :fallback-avatar="avatar"
      :fallback-avatar-thumb="avatarThumb"
      :fallback-name="nickname"
      :saving="saving"
      :upload="upload"
      :save="saveWelcome || save"
    />

    <SplashSettingsCard
      v-if="saveSplash"
      :splash-enabled="splashEnabled !== false"
      :splash-avatar="splashAvatar || ''"
      :splash-avatar-thumb="splashAvatarThumb || ''"
      :splash-watermark="splashWatermark || ''"
      :saving="saving"
      :upload="upload"
      :save="saveSplash"
    />

    <el-card shadow="never" class="card">
      <template #header>
        <div class="card-head">
          <div>
            <h3>对话入口</h3>
            <p>独立全屏对话链接，以及可嵌入网站的 iframe 代码</p>
          </div>
        </div>
      </template>
      <el-form label-position="top" style="max-width: 720px">
        <el-form-item label="对话链接">
          <div class="copy-row">
            <el-input :model-value="chatUrl" readonly />
            <el-button type="primary" plain :disabled="!chatUrl" @click="copy(chatUrl, '链接')">复制</el-button>
          </div>
        </el-form-item>
        <el-form-item label="嵌入代码">
          <el-input :model-value="embedCode" type="textarea" :rows="3" readonly />
          <div class="embed-actions">
            <el-button type="primary" plain :disabled="!embedCode" @click="copy(embedCode, '嵌入代码')">
              复制代码
            </el-button>
          </div>
        </el-form-item>
      </el-form>
    </el-card>
  </div>
</template>

<style scoped>
.settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 880px;
}

.card {
  border: 1px solid var(--hz-line);
  border-radius: 12px;
}

.card-head h3 {
  margin: 0 0 4px;
  font-size: 16px;
}

.card-head p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
}

.avatar-row,
.copy-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.copy-row :deep(.el-input) {
  flex: 1;
}

.embed-actions {
  margin-top: 8px;
}
</style>
