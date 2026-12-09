<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { usePresenceStore } from '@/stores/presence'
import type { ConversationDetail, IpBlacklistItem, StaffChatApi } from '@/types'
import { formatDateTime, reservedParts } from '@/utils/chat'
import { deviceSubline, deviceTitle } from '@/utils/device'
import { displayEntryUrl } from '@/utils/entry'

const props = defineProps<{
  conversation: ConversationDetail | null
  showAgentMeta?: boolean
  saving?: boolean
  api: Pick<StaffChatApi, 'listIpBlacklist' | 'addIpBlacklist' | 'removeIpBlacklist'>
}>()

const emit = defineEmits<{
  save: [remark: string]
}>()

const presence = usePresenceStore()
const remark = ref('')
const blocking = ref(false)
const blacklist = ref<IpBlacklistItem[]>([])

watch(
  () => props.conversation?.id,
  () => {
    remark.value = props.conversation?.remark || ''
    loadBlacklist()
  },
  { immediate: true },
)

const online = computed(() => {
  const item = props.conversation
  if (!item) return false
  return presence.isVisitorOnline(item.id, item.visitorOnline)
})

const region = computed(() => {
  const item = props.conversation
  if (!item) return ''
  return [item.province, item.city].filter((part) => part && part.trim()).join(' ')
})

const deviceName = computed(() => (props.conversation ? deviceTitle(props.conversation) : ''))
const deviceLine = computed(() => (props.conversation ? deviceSubline(props.conversation) : ''))
const entryUrl = computed(() => displayEntryUrl(props.conversation?.entryUrl))

function copyEntryUrl() {
  const url = entryUrl.value
  if (!url) return
  const done = () => ElMessage.success('已复制来源链接')
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(() => fallbackCopy(url, done))
  } else {
    fallbackCopy(url, done)
  }
}

function fallbackCopy(text: string, done: () => void) {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  try {
    document.execCommand('copy')
    done()
  } catch {
    ElMessage.error('复制失败，请手动复制')
  }
  document.body.removeChild(ta)
}


const reserved = computed(() => {
  const item = props.conversation
  if (!item?.reservedAt) return null
  return { ...reservedParts(item), at: item.reservedAt }
})

const blockedItem = computed(() => {
  const ip = props.conversation?.ip?.trim()
  if (!ip) return null
  return blacklist.value.find((item) => item.ip === ip) || null
})

async function loadBlacklist() {
  try {
    blacklist.value = await props.api.listIpBlacklist()
  } catch {
    blacklist.value = []
  }
}

async function blockIp() {
  const ip = props.conversation?.ip?.trim()
  if (!ip) return
  try {
    await ElMessageBox.confirm(`确定拉黑 IP ${ip} 吗？拉黑后该地址将无法进入客服会话。`, '拉黑 IP', {
      type: 'warning',
      confirmButtonText: '拉黑',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  blocking.value = true
  try {
    const item = await props.api.addIpBlacklist({ ip })
    blacklist.value = [item, ...blacklist.value.filter((row) => row.ip !== ip)]
    ElMessage.success('已拉黑该 IP')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '拉黑失败')
  } finally {
    blocking.value = false
  }
}

async function unblockIp() {
  const item = blockedItem.value
  if (!item) return
  try {
    await ElMessageBox.confirm(`确定取消拉黑 ${item.ip} 吗？`, '取消拉黑', {
      confirmButtonText: '取消拉黑',
      cancelButtonText: '返回',
    })
  } catch {
    return
  }
  blocking.value = true
  try {
    await props.api.removeIpBlacklist(item.id)
    blacklist.value = blacklist.value.filter((row) => row.id !== item.id)
    ElMessage.success('已取消拉黑')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '取消拉黑失败')
  } finally {
    blocking.value = false
  }
}

function save() {
  if (!props.conversation) return
  emit('save', remark.value)
}
</script>

<template>
  <aside class="side">
    <header class="head">访客资料</header>
    <div v-if="conversation" class="body">
      <div class="field">
        <span class="label">客户编号</span>
        <strong class="value id">{{ conversation.visitorPublicId }}</strong>
      </div>
      <div class="field">
        <span class="label">在线状态</span>
        <span class="value presence" :class="{ on: online }">
          <i></i>{{ online ? '在线' : '离线' }}
        </span>
      </div>
      <div class="field">
        <span class="label">来源地区</span>
        <span class="value">{{ region || '暂无' }}</span>
      </div>
      <div class="field">
        <span class="label">设备</span>
        <strong class="value">{{ deviceName || '暂无' }}</strong>
        <span v-if="deviceName && deviceLine" class="device-sub">{{ deviceLine }}</span>
      </div>
      <div class="field">
        <span class="label">来源链接</span>
        <div v-if="entryUrl" class="ip-row">
          <span class="value">{{ entryUrl }}</span>
          <el-button link size="small" @click="copyEntryUrl">复制</el-button>
        </div>
        <span v-else class="value">暂无</span>
      </div>
      <div class="field">
        <span class="label">IP 地址</span>
        <div class="ip-row">
          <span class="value">{{ conversation.ip || '暂无' }}</span>
          <el-tag v-if="blockedItem" type="danger" effect="light" size="small">已拉黑</el-tag>
        </div>
        <div v-if="conversation.ip" class="ip-actions">
          <el-button v-if="!blockedItem" type="danger" plain :loading="blocking" @click="blockIp">
            拉黑此 IP
          </el-button>
          <el-button v-else :loading="blocking" @click="unblockIp">取消拉黑</el-button>
        </div>
      </div>
      <div v-if="showAgentMeta" class="field">
        <span class="label">接待客服</span>
        <span class="value">
          {{
            conversation.ownerType === 'agent'
              ? conversation.agentName || conversation.agentUsername || '二级客服'
              : '一级团队'
          }}
        </span>
      </div>
      <div class="field">
        <span class="label">开始时间</span>
        <span class="value">{{ formatDateTime(conversation.createdAt) }}</span>
      </div>
      <template v-if="reserved">
        <div class="field">
          <span class="label">预留姓名</span>
          <span class="value">{{ reserved.name || '—' }}</span>
        </div>
        <div class="field">
          <span class="label">预留手机号</span>
          <span class="value">{{ reserved.phone || '—' }}</span>
        </div>
        <div class="field">
          <span class="label">预留时间</span>
          <span class="value">{{ formatDateTime(reserved.at) }}</span>
        </div>
      </template>
      <el-form label-position="top" @submit.prevent="save">
        <el-form-item label="用户备注">
          <el-input
            v-model="remark"
            type="textarea"
            :rows="5"
            maxlength="200"
            show-word-limit
            placeholder="仅内部可见，方便识别这位访客"
          />
        </el-form-item>
        <el-button type="primary" :loading="saving" @click="save">保存备注</el-button>
      </el-form>
    </div>
    <el-empty v-else description="选择会话后查看资料" :image-size="64" />
  </aside>
</template>

<style scoped>
.side {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  border-left: 1px solid var(--hz-line);
}

.head {
  height: 52px;
  display: flex;
  align-items: center;
  padding: 0 16px;
  border-bottom: 1px solid var(--hz-line);
  font-weight: 600;
  font-size: 14px;
}

.body {
  padding: 16px;
  overflow: auto;
}

.field {
  margin-bottom: 14px;
}

.label {
  display: block;
  font-size: 12px;
  color: var(--hz-muted);
  margin-bottom: 4px;
}

.value {
  font-size: 13px;
  word-break: break-all;
}

.device-sub {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--hz-muted);
}

.value.id {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  letter-spacing: 0.06em;
  font-size: 16px;
}

.ip-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ip-actions {
  margin-top: 8px;
}

.presence {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #8a9390;
}

.presence i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #c5cdca;
}

.presence.on {
  color: var(--hz-primary-deep);
}

.presence.on i {
  background: #19b26b;
}
</style>
