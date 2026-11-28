<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as agentApi from '@/api/agent'
import ProfileSettings from '@/components/cs/ProfileSettings.vue'
import { useAgentSessionStore } from '@/stores/agentSession'
import type { ServiceHoursFields, SplashFields, WelcomeFields } from '@/types'
import { isNotifySoundEnabled, setNotifySoundEnabled } from '@/utils/notifySound'

const session = useAgentSessionStore()
const saving = ref(false)
const soundOn = ref(isNotifySoundEnabled())

function onSoundChange(value: string | number | boolean) {
  const on = Boolean(value)
  soundOn.value = on
  setNotifySoundEnabled(on)
}

const agent = computed(() => session.state.agent)

async function upload(file: File) {
  const result = await agentApi.upload(file)
  return result.path
}

async function save(payload: { csNickname?: string; csAvatar?: string } & SplashFields & ServiceHoursFields & WelcomeFields) {
  saving.value = true
  try {
    const next = await agentApi.updateProfile(payload)
    session.setAgent(next)
    ElMessage.success('已更新')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="page" v-if="agent">
    <div class="pref">
      <span>新消息提示音</span>
      <el-switch v-model="soundOn" @change="onSoundChange" />
    </div>
    <ProfileSettings
      :nickname="agent.csNickname || agent.nickname || agent.name || ''"
      :avatar="agent.csAvatar || agent.avatar || ''"
      :avatar-thumb="agent.csAvatarThumb || agent.avatarThumb || ''"
      :chat-url="agent.chatUrl"
      :embed-code="agent.embedCode"
      :splash-enabled="agent.splashEnabled !== false"
      :splash-avatar="agent.splashAvatar || ''"
      :splash-avatar-thumb="agent.splashAvatarThumb || ''"
      :splash-watermark="agent.splashWatermark || ''"
      :welcome-text="agent.welcomeText || ''"
      :welcome-image="agent.welcomeImage || ''"
      :welcome-avatar="agent.welcomeAvatar || ''"
      :welcome-avatar-thumb="agent.welcomeAvatarThumb || ''"
      :service-start="agent.serviceStart || '09:00'"
      :service-end="agent.serviceEnd || '21:00'"
      :saving="saving"
      :upload="upload"
      :save="save"
      :save-splash="save"
      :save-welcome="save"
    />
  </div>
</template>

<style scoped>
.page {
  max-width: 880px;
  margin: 0 auto;
  width: 100%;
  padding: 8px 8px 24px;
}

@media (max-width: 800px) {
  .page {
    padding: 16px 12px 24px;
  }
}

.pref {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
  padding: 14px 16px;
  border: 1px solid var(--hz-line);
  border-radius: 12px;
  background: #fff;
  color: #1a2b28;
  font-size: 14px;
}
</style>
