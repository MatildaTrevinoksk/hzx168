<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as teamApi from '@/api/team'
import ProfileSettings from '@/components/cs/ProfileSettings.vue'
import { useTeamStore } from '@/stores/team'
import { formatSeatQuota } from '@/utils/chat'
import { isNotifySoundEnabled, setNotifySoundEnabled } from '@/utils/notifySound'
import type { ServiceHoursFields, SplashFields, WelcomeFields } from '@/types'

const team = useTeamStore()
const saving = ref(false)
const soundOn = ref(isNotifySoundEnabled())

function onSoundChange(value: string | number | boolean) {
  const on = Boolean(value)
  soundOn.value = on
  setNotifySoundEnabled(on)
}

const profile = computed(() => team.profile)

async function upload(file: File) {
  const result = await teamApi.upload(file)
  return result.path
}

async function save(payload: { csNickname?: string; csAvatar?: string } & SplashFields & ServiceHoursFields & WelcomeFields) {
  saving.value = true
  try {
    const next = await teamApi.updateProfile(payload)
    team.setProfile(next)
    ElMessage.success('已更新')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="page" v-if="profile">
    <div class="quota">
      <span>坐席额度：{{ formatSeatQuota(profile.seatQuota) }}</span>
      <span>已开通：{{ profile.enabledAgentCount }}</span>
    </div>
    <div class="pref">
      <span>新消息提示音</span>
      <el-switch v-model="soundOn" @change="onSoundChange" />
    </div>
    <ProfileSettings
      :nickname="profile.csNickname || profile.nickname || ''"
      :avatar="profile.csAvatar || profile.avatar || ''"
      :avatar-thumb="profile.csAvatarThumb || profile.avatarThumb || ''"
      :chat-url="profile.chatUrl"
      :embed-code="profile.embedCode"
      :splash-enabled="profile.splashEnabled !== false"
      :splash-avatar="profile.splashAvatar || ''"
      :splash-avatar-thumb="profile.splashAvatarThumb || ''"
      :splash-watermark="profile.splashWatermark || ''"
      :welcome-text="profile.welcomeText || ''"
      :welcome-image="profile.welcomeImage || ''"
      :welcome-avatar="profile.welcomeAvatar || ''"
      :welcome-avatar-thumb="profile.welcomeAvatarThumb || ''"
      :service-start="profile.serviceStart || '09:00'"
      :service-end="profile.serviceEnd || '21:00'"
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

.quota {
  display: flex;
  gap: 16px;
  color: var(--hz-muted);
  font-size: 13px;
  margin-bottom: 16px;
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
