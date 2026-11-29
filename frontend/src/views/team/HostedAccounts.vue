<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { toDataURL } from 'qrcode'
import * as deployApi from '@/api/deploy'
import { useTeamStore } from '@/stores/team'
import type { HostedAccount, QrHostSession, TeamDeployPlatform } from '@/types'

const team = useTeamStore()
const loading = ref(false)
const accounts = ref<HostedAccount[]>([])
const platforms = ref<TeamDeployPlatform[]>([])
const platformFilter = ref('all')
const qrVisible = ref(false)
const qrStarting = ref(false)
const qrCancelling = ref(false)
const pickPlatform = ref('')
const session = ref<QrHostSession | null>(null)
const qrDataUrl = ref('')
const remainText = ref('')
let pollTimer: ReturnType<typeof setInterval> | null = null
let remainTimer: ReturnType<typeof setInterval> | null = null

const grantedCodes = computed(() => new Set(platforms.value.map((item) => item.code)))

const visibleAccounts = computed(() => {
  if (platformFilter.value === 'all') return accounts.value
  return accounts.value.filter((item) => item.platform === platformFilter.value)
})

const filterOptions = computed(() => {
  const codes = new Map<string, string>()
  for (const item of platforms.value) codes.set(item.code, item.name)
  for (const item of accounts.value) {
    if (!codes.has(item.platform)) codes.set(item.platform, item.platformName || item.platform)
  }
  return [{ code: 'all', name: '全部' }, ...[...codes.entries()].map(([code, name]) => ({ code, name }))]
})

function formatTime(value?: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function accountTitle(row: HostedAccount) {
  return row.displayName || row.accountName || '未命名账号'
}

function statusLabel(row: HostedAccount) {
  if (row.status === 'revoked') return '权限已收回'
  if (row.status === 'disabled') return '已关闭'
  return '可用'
}

function statusType(row: HostedAccount) {
  if (row.status === 'revoked') return 'danger'
  if (row.status === 'disabled') return 'warning'
  return 'success'
}

function statusReason(row: HostedAccount) {
  if (row.status === 'revoked') return '超管已收回接口权限，该账号已不可用'
  return ''
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

async function load() {
  loading.value = true
  try {
    const [platformList, list] = await Promise.all([
      deployApi.fetchTeamPlatforms(),
      deployApi.fetchHostedAccounts(),
    ])
    platforms.value = platformList
    accounts.value = list
    team.grantedPlatforms = platformList
    team.setHostedAccounts(list)
  } catch (error) {
    ElMessage.error(errorMessage(error, '加载托管账号失败'))
  } finally {
    loading.value = false
  }
}

async function renderQr(content: string) {
  qrDataUrl.value = await toDataURL(content, {
    width: 240,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#16332f', light: '#ffffff' },
  })
}

function updateRemain() {
  const expiresAt = session.value?.expiresAt
  if (!expiresAt) {
    remainText.value = ''
    return
  }
  const ms = new Date(expiresAt).getTime() - Date.now()
  if (ms <= 0) {
    remainText.value = '已过期'
    return
  }
  const seconds = Math.ceil(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  remainText.value = `剩余 ${minutes}:${String(rest).padStart(2, '0')}`
}

function stopTimers() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (remainTimer) {
    clearInterval(remainTimer)
    remainTimer = null
  }
}

function startTimers() {
  stopTimers()
  updateRemain()
  remainTimer = setInterval(updateRemain, 1000)
  pollTimer = setInterval(() => {
    pollSession().catch(() => {})
  }, 2000)
}

async function pollSession() {
  const current = session.value
  if (!current || !qrVisible.value) return
  const next = await deployApi.fetchQrSession(current.id)
  session.value = next
  if (next.qrContent && next.qrContent !== current.qrContent) {
    await renderQr(next.qrContent)
  }
  if (next.status === 'confirmed') {
    stopTimers()
    ElMessage.success('托管成功')
    qrVisible.value = false
    session.value = null
    qrDataUrl.value = ''
    await load()
    return
  }
  if (next.status === 'expired' || next.status === 'cancelled') {
    stopTimers()
  }
}

function sessionHint(row: QrHostSession) {
  if (row.status === 'scanned') return '已扫码，请在手机上确认托管'
  if (row.status === 'confirmed') return '托管成功'
  if (row.status === 'expired') return '二维码已过期，请重新发起'
  if (row.status === 'cancelled') return '已取消本次托管'
  return '请用对应平台的官方 App 扫描登录二维码'
}

async function chooseAndStart() {
  if (!platforms.value.length) {
    ElMessage.warning('暂无可用的接口权限，请先联系超管授权')
    return
  }
  if (platforms.value.length === 1) {
    await startQr(platforms.value[0].code)
    return
  }
  pickVisible.value = true
}

const pickVisible = ref(false)

async function confirmPick() {
  if (!pickPlatform.value) {
    ElMessage.warning('请选择平台')
    return
  }
  pickVisible.value = false
  await startQr(pickPlatform.value)
}

async function startQr(platform: string) {
  if (!grantedCodes.value.has(platform)) {
    ElMessage.warning('该平台权限已收回，无法继续扫码托管')
    return
  }
  qrStarting.value = true
  try {
    const next = await deployApi.createQrSession(platform)
    session.value = next
    qrDataUrl.value = ''
    if (next.qrContent) await renderQr(next.qrContent)
    qrVisible.value = true
    startTimers()
  } catch (error) {
    ElMessage.error(errorMessage(error, '创建扫码会话失败'))
  } finally {
    qrStarting.value = false
  }
}

async function cancelQr() {
  const current = session.value
  if (!current) {
    qrVisible.value = false
    return
  }
  if (current.status !== 'pending' && current.status !== 'scanned') {
    qrVisible.value = false
    session.value = null
    stopTimers()
    return
  }
  qrCancelling.value = true
  try {
    await deployApi.cancelQrSession(current.id)
  } catch (error) {
    if (current.status === 'pending' || current.status === 'scanned') {
      ElMessage.error(errorMessage(error, '取消失败'))
      qrCancelling.value = false
      return
    }
  } finally {
    qrCancelling.value = false
  }
  stopTimers()
  qrVisible.value = false
  session.value = null
  qrDataUrl.value = ''
}

function onQrDialogClosed() {
  const current = session.value
  stopTimers()
  if (current && (current.status === 'pending' || current.status === 'scanned')) {
    deployApi.cancelQrSession(current.id).catch(() => {})
  }
  session.value = null
  qrDataUrl.value = ''
}

async function renameAccount(row: HostedAccount) {
  try {
    const { value } = await ElMessageBox.prompt('给这个托管账号起一个便于识别的名称', '修改名称', {
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputValue: row.displayName || row.accountName || '',
      inputPlaceholder: '显示名称',
      inputValidator: (input) => {
        if (input != null && String(input).trim().length > 64) return '名称不超过 64 个字'
        return true
      },
    })
    const displayName = String(value ?? '').trim()
    const next = await deployApi.updateHostedAccount(row.id, { displayName })
    accounts.value = accounts.value.map((item) => (item.id === next.id ? next : item))
    team.setHostedAccounts(accounts.value)
    ElMessage.success('已更新')
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(errorMessage(error, '更新失败'))
  }
}

async function toggleAccount(row: HostedAccount) {
  if (row.status === 'revoked') return
  const enabled = row.status !== 'enabled'
  const action = enabled ? '启用' : '关闭'
  try {
    await ElMessageBox.confirm(`确定要${action}托管账号「${accountTitle(row)}」吗？`, `${action}账号`, {
      type: 'warning',
      confirmButtonText: action,
      cancelButtonText: '取消',
    })
    const next = await deployApi.updateHostedAccount(row.id, { status: enabled ? 'enabled' : 'disabled' })
    accounts.value = accounts.value.map((item) => (item.id === next.id ? next : item))
    team.setHostedAccounts(accounts.value)
    ElMessage.success(`已${action}`)
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(errorMessage(error, `${action}失败`))
  }
}

async function unbind(row: HostedAccount) {
  try {
    await ElMessageBox.confirm(
      `解绑后，使用该账号发布的部署链接将无法继续访问。确定解绑「${accountTitle(row)}」吗？`,
      '解绑账号',
      { type: 'warning', confirmButtonText: '解绑', cancelButtonText: '取消' },
    )
    await deployApi.unbindHostedAccount(row.id)
    accounts.value = accounts.value.filter((item) => item.id !== row.id)
    team.setHostedAccounts(accounts.value)
    ElMessage.success('已解绑')
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(errorMessage(error, '解绑失败'))
  }
}

onMounted(load)
onUnmounted(() => {
  stopTimers()
})
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>托管账号</h2>
        <p>扫码登录绑定千问、豆包账号，可同时托管多个。凭证归团队保管，客服可以使用这些账号，但看不到登录态。</p>
      </div>
      <el-button type="primary" :loading="qrStarting" :disabled="!platforms.length" @click="chooseAndStart">
        扫码托管
      </el-button>
    </div>

    <el-alert
      v-if="!loading && !platforms.length"
      type="warning"
      :closable="false"
      class="banner"
      title="当前没有可用的接口权限。若列表里仍有账号，说明这些账号已收回权限。"
    />

    <el-card v-loading="loading" shadow="never" class="panel">
      <div class="toolbar">
        <el-radio-group v-model="platformFilter" class="filters">
          <el-radio-button v-for="item in filterOptions" :key="item.code" :value="item.code">
            {{ item.name }}
          </el-radio-button>
        </el-radio-group>
        <el-button @click="load">刷新</el-button>
      </div>

      <el-table :data="visibleAccounts" empty-text="暂无托管账号" class="desktop-table">
        <el-table-column label="平台" width="100">
          <template #default="{ row }">{{ row.platformName }}</template>
        </el-table-column>
        <el-table-column label="显示名称" min-width="140">
          <template #default="{ row }">{{ accountTitle(row) }}</template>
        </el-table-column>
        <el-table-column label="账号" min-width="140">
          <template #default="{ row }">{{ row.accountName || '—' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="140">
          <template #default="{ row }">
            <el-tag :type="statusType(row)" effect="light">{{ statusLabel(row) }}</el-tag>
            <div v-if="statusReason(row)" class="reason">{{ statusReason(row) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="最近绑定" min-width="180">
          <template #default="{ row }">{{ formatTime(row.lastBoundAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="220" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="renameAccount(row)">改名</el-button>
            <el-button
              v-if="row.status !== 'revoked'"
              :type="row.status === 'enabled' ? 'warning' : 'success'"
              link
              @click="toggleAccount(row)"
            >
              {{ row.status === 'enabled' ? '关闭' : '启用' }}
            </el-button>
            <el-button type="danger" link @click="unbind(row)">解绑</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards">
        <el-empty v-if="!loading && !visibleAccounts.length" description="暂无托管账号" />
        <el-card v-for="row in visibleAccounts" :key="row.id" class="item-card" shadow="never">
          <div class="item-top">
            <strong>{{ accountTitle(row) }}</strong>
            <el-tag :type="statusType(row)" effect="light" size="small">{{ statusLabel(row) }}</el-tag>
          </div>
          <p>平台：{{ row.platformName }}</p>
          <p>账号：{{ row.accountName || '—' }}</p>
          <p>最近绑定：{{ formatTime(row.lastBoundAt) }}</p>
          <p v-if="statusReason(row)" class="reason">{{ statusReason(row) }}</p>
          <div class="item-actions">
            <el-button type="primary" plain @click="renameAccount(row)">改名</el-button>
            <el-button v-if="row.status !== 'revoked'" @click="toggleAccount(row)">
              {{ row.status === 'enabled' ? '关闭' : '启用' }}
            </el-button>
            <el-button type="danger" plain @click="unbind(row)">解绑</el-button>
          </div>
        </el-card>
      </div>
    </el-card>

    <el-dialog v-model="pickVisible" title="选择托管平台" width="92%" style="max-width: 420px">
      <el-form label-position="top">
        <el-form-item label="接口平台">
          <el-select v-model="pickPlatform" placeholder="请选择平台" style="width: 100%">
            <el-option v-for="item in platforms" :key="item.code" :label="item.name" :value="item.code" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="pickVisible = false">取消</el-button>
        <el-button type="primary" :loading="qrStarting" @click="confirmPick">开始扫码</el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="qrVisible"
      title="扫码托管"
      width="92%"
      style="max-width: 420px"
      :close-on-click-modal="false"
      @closed="onQrDialogClosed"
    >
      <div v-if="session" class="qr-box">
        <p class="qr-platform">{{ session.platformName }}</p>
        <div class="qr-frame">
          <img v-if="qrDataUrl" :src="qrDataUrl" alt="托管二维码" width="240" height="240" />
        </div>
        <p class="qr-hint">{{ sessionHint(session) }}</p>
        <p v-if="remainText" class="muted">{{ remainText }}</p>
      </div>
      <template #footer>
        <el-button :loading="qrCancelling" @click="cancelQr">
          {{ session && (session.status === 'expired' || session.status === 'cancelled') ? '关闭' : '取消' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page {
  max-width: 1120px;
  width: 100%;
  margin: 0 auto;
  padding: 8px 8px 24px;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 4px;
  font-size: 22px;
}

.head p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
}

.muted,
.item-card p,
.reason,
.qr-hint {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
  line-height: 1.6;
}

.banner {
  margin-bottom: 16px;
}

.panel {
  border: 1px solid var(--hz-line);
  border-radius: 16px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.reason {
  margin-top: 4px;
  color: var(--el-color-danger);
  font-size: 12px;
}

.cards {
  display: none;
}

.item-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}

.item-top,
.item-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.item-card p {
  margin: 4px 0;
}

.item-actions {
  justify-content: flex-start;
  flex-wrap: wrap;
  margin-top: 12px;
}

.qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
}

.qr-platform {
  margin: 0;
  font-weight: 650;
}

.qr-frame {
  width: 240px;
  height: 240px;
  border: 1px solid var(--hz-line);
  border-radius: 12px;
  background: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 800px) {
  .page {
    padding: 16px 12px 24px;
  }

  .head,
  .toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .desktop-table {
    display: none;
  }

  .cards {
    display: block;
  }
}
</style>
