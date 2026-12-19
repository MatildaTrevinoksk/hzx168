<script setup lang="ts">
import { Phone, PhoneFilled, Microphone, Mute } from '@element-plus/icons-vue'
import CsAvatar from '@/components/cs/CsAvatar.vue'
import type { VoiceCallPhase } from '@/composables/useVoiceCall'

defineProps<{
  visible: boolean
  phase: VoiceCallPhase
  outgoing: boolean
  statusText: string
  durationLabel: string
  muted: boolean
  peerName: string
  peerAvatar?: string
  peerAvatarThumb?: string
  micBlocked?: boolean
}>()

const emit = defineEmits<{
  accept: []
  reject: []
  hangup: []
  toggleMute: []
  retryMic: []
}>()
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="voice-root" :class="{ connected: phase === 'connected' }" role="dialog" aria-modal="true">
      <div v-if="phase === 'connected'" class="connected-page">
        <div class="connected-body">
          <CsAvatar
            :size="112"
            inverse
            :src="peerAvatar"
            :thumb="peerAvatarThumb"
            :name="peerName"
          />
          <strong class="peer-name">{{ peerName || '语音通话' }}</strong>
          <div class="duration">{{ durationLabel }}</div>
          <p class="hint">通话中</p>
        </div>
        <div class="connected-actions">
          <button
            type="button"
            class="action mute"
            :class="{ on: muted }"
            :title="muted ? '取消静音' : '静音'"
            @click="emit('toggleMute')"
          >
            <el-icon :size="26"><Mute v-if="muted" /><Microphone v-else /></el-icon>
            <span>{{ muted ? '已静音' : '静音' }}</span>
          </button>
          <button type="button" class="action hangup" title="挂断" @click="emit('hangup')">
            <el-icon :size="28"><PhoneFilled /></el-icon>
            <span>挂断</span>
          </button>
        </div>
      </div>

      <div v-else class="sheet-mask" @click.self="phase === 'ringing' ? undefined : emit('hangup')">
        <div class="sheet">
          <CsAvatar
            :size="72"
            :src="peerAvatar"
            :thumb="peerAvatarThumb"
            :name="peerName"
          />
          <strong class="sheet-name">{{ peerName || '语音通话' }}</strong>
          <p class="sheet-status">{{ statusText }}</p>
          <div v-if="micBlocked" class="mic-blocked">
            <p class="mic-blocked-text">麦克风没有打开。先点下面的按钮重新申请。</p>
            <button type="button" class="mic-retry" @click.stop="emit('retryMic')">重新申请麦克风</button>
            <div class="mic-help">
              <p>点上面的按钮后，浏览器一般会弹出「是否允许麦克风」。若没有弹窗，说明以前选过不允许，需要手动打开：</p>
              <p>iPhone 自带浏览器：点地址栏左边的「aA」，选「网站设置」，把「麦克风」改成允许。</p>
              <p>安卓 Chrome：点地址栏左边的锁或图标，选「权限」，把「麦克风」改成允许。</p>
              <p>iPhone：打开手机「设置」，进入「隐私与安全性」，再进「麦克风」，确认浏览器是打开的。</p>
              <p>在微信里打开的：打开手机「设置」，找到「微信」，确认「麦克风」是打开的。</p>
              <p>改好后回到这里，再点一次「重新申请麦克风」。</p>
            </div>
          </div>
          <div class="sheet-actions">
            <template v-if="phase === 'ringing' && !outgoing">
              <button type="button" class="round-item reject" aria-label="拒绝" @click.stop="emit('reject')">
                <span class="round reject"><el-icon :size="28"><PhoneFilled /></el-icon></span>
                <span class="round-label">拒绝</span>
              </button>
              <button type="button" class="round-item accept" aria-label="接听" @click.stop="emit('accept')">
                <span class="round accept"><el-icon :size="28"><Phone /></el-icon></span>
                <span class="round-label">接听</span>
              </button>
            </template>
            <button v-else type="button" class="round-item reject" aria-label="挂断" @click.stop="emit('hangup')">
              <span class="round reject"><el-icon :size="28"><PhoneFilled /></el-icon></span>
              <span class="round-label">挂断</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style>
.voice-root {
  position: fixed;
  inset: 0;
  /* 高于开屏 4000 和 Element Plus 通知 9999，避免被任何浮层盖住 */
  z-index: 2147483000;
  pointer-events: auto;
  isolation: isolate;
}

.voice-root .sheet-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: rgba(8, 28, 26, 0.42);
  padding: 16px;
  padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  box-sizing: border-box;
}

.voice-root .sheet {
  width: min(420px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 28px 20px 22px;
  border-radius: 20px 20px 16px 16px;
  background: #fff;
  box-shadow: 0 -8px 28px rgba(11, 110, 100, 0.18);
  box-sizing: border-box;
}

.voice-root .sheet-name {
  font-size: 18px;
  color: var(--hz-ink, #17332f);
  line-height: 1.3;
}

.voice-root .sheet-status {
  margin: 0;
  font-size: 14px;
  color: var(--hz-muted, #6b7c78);
}

.voice-root .mic-blocked {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 100%;
  margin-top: 4px;
}

.voice-root .mic-blocked-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  text-align: center;
  color: #c2410c;
}

.voice-root .mic-help {
  width: 100%;
  padding: 10px 12px;
  border-radius: 10px;
  background: #f4f7f6;
  box-sizing: border-box;
  text-align: left;
}

.voice-root .mic-help p {
  margin: 0 0 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--hz-muted, #5b6b67);
}

.voice-root .mic-help p:last-child {
  margin-bottom: 0;
}

.voice-root button.mic-retry {
  margin: 0;
  padding: 10px 22px;
  border: 0;
  border-radius: 22px;
  background: #0e8f82;
  color: #fff;
  font: inherit;
  font-size: 15px;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.voice-root .sheet-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 56px;
  margin-top: 12px;
  width: 100%;
}

.voice-root button.round-item {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 6px 10px;
  border: 0;
  background: transparent;
  color: var(--hz-ink, #17332f);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.voice-root .round-label {
  pointer-events: none;
  line-height: 20px;
}

.voice-root .round {
  pointer-events: none;
  box-sizing: border-box;
  width: 64px;
  height: 64px;
  min-width: 64px;
  min-height: 64px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: #fff;
  cursor: pointer;
  position: relative;
  z-index: 1;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.16);
}

.voice-root .round.reject {
  background: #e14b4b;
}

.voice-root .round.reject .el-icon {
  transform: rotate(135deg);
}

.voice-root .round.accept {
  background: #0e8f82;
}


.voice-root .connected-page {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: #0b6e64;
  color: #fff;
}

.voice-root .connected-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
}

.voice-root .peer-name {
  font-size: 22px;
  font-weight: 700;
}

.voice-root .duration {
  font-size: 34px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: #fff;
}

.voice-root .hint {
  margin: 0;
  opacity: 0.82;
  font-size: 14px;
}

.voice-root .connected-actions {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 48px;
  padding: 28px 20px 40px;
}

.voice-root .action {
  width: 72px;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  border: 0;
  background: transparent;
  color: #fff;
  cursor: pointer;
  font-size: 13px;
}

.voice-root .action > .el-icon {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.voice-root .action.mute > .el-icon {
  border: 2px solid rgba(255, 255, 255, 0.88);
  background: transparent;
}

.voice-root .action.mute.on > .el-icon {
  background: rgba(255, 255, 255, 0.18);
}

.voice-root .action.hangup > .el-icon {
  background: #e14b4b;
  transform: rotate(135deg);
}
</style>
