<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as poolApi from '@/api/domain-pool'
import type { CloudflareZone, DomainPoolItem, DomainPoolSettings } from '@/api/domain-pool'

const settings = ref<DomainPoolSettings | null>(null)
const token = ref('')
const visitorIp = ref('')
const savingSettings = ref(false)
const zones = ref<CloudflareZone[]>([])
const loadingZones = ref(false)
const zoneSelection = ref<CloudflareZone[]>([])
const importing = ref(false)
const pool = ref<DomainPoolItem[]>([])
const loadingPool = ref(false)
const poolSelection = ref<DomainPoolItem[]>([])
const removing = ref(false)
const recheckingId = ref(0)

const selectedZoneCount = computed(() => zoneSelection.value.length)
const selectedPoolCount = computed(() => poolSelection.value.length)

function tagType(row: DomainPoolItem) {
  if (row.usable) return 'success'
  if (row.wechatState === 'continue') return 'warning'
  if (row.wechatState === 'blocked') return 'danger'
  return 'info'
}

function holder(row: DomainPoolItem) {
  if (row.useForTeam) return `一级团队 ${row.boundTeamUsername || ''}`.trim()
  if (row.boundAgentId) return `${row.boundAgentName || '客服'}${row.boundTeamUsername ? ' / ' + row.boundTeamUsername : ''}`
  return '未使用'
}

async function loadSettings() {
  settings.value = await poolApi.fetchSettings()
  visitorIp.value = settings.value.visitorIp || ''
}

async function loadPool() {
  loadingPool.value = true
  try {
    pool.value = await poolApi.fetchPool()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载域名池失败')
  } finally {
    loadingPool.value = false
  }
}

async function saveToken() {
  const value = token.value.trim()
  if (!value) {
    ElMessage.warning('请先填写 Cloudflare API Token')
    return
  }
  savingSettings.value = true
  try {
    settings.value = await poolApi.saveSettings({ token: value })
    token.value = ''
    ElMessage.success(settings.value.tokenHint ? `Token 已保存，末四位 ${settings.value.tokenHint}` : 'Token 已保存')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    savingSettings.value = false
  }
}

async function clearToken() {
  try {
    await ElMessageBox.confirm('清除后将无法拉取域名或改解析，已入库的域名仍保留。确定清除？', '清除 Token', {
      type: 'warning',
    })
  } catch {
    return
  }
  savingSettings.value = true
  try {
    settings.value = await poolApi.saveSettings({ clearToken: true })
    ElMessage.success('已清除 Token')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '清除失败')
  } finally {
    savingSettings.value = false
  }
}

async function saveIp() {
  const ip = visitorIp.value.trim()
  if (!ip) {
    ElMessage.warning('请填写访客前端 IP')
    return
  }
  savingSettings.value = true
  try {
    settings.value = await poolApi.saveSettings({ visitorIp: ip })
    const failed = settings.value.dnsFailed || []
    if (failed.length) {
      ElMessage.warning(`IP 已保存，${failed.length} 个域名的解析没有更新`)
    } else if (settings.value.dnsUpdated) {
      ElMessage.success(`IP 已保存，已更新 ${settings.value.dnsUpdated} 条解析`)
    } else {
      ElMessage.success('IP 已保存')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    savingSettings.value = false
  }
}

async function pullZones() {
  loadingZones.value = true
  try {
    zones.value = await poolApi.fetchZones()
    zoneSelection.value = []
    if (!zones.value.length) ElMessage.info('这个账号下没有可导入的域名')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '拉取失败')
  } finally {
    loadingZones.value = false
  }
}

async function importSelected() {
  const picked = zoneSelection.value.slice()
  if (!picked.length) {
    ElMessage.warning('请先勾选要导入的域名')
    return
  }
  importing.value = true
  let ok = 0
  let rejected = 0
  try {
    for (const zone of picked) {
      const results = await poolApi.importZones([{ id: zone.id, name: zone.name }])
      const result = results[0]
      if (result && result.ok && result.item && result.item.usable) ok += 1
      else rejected += 1
      if (result && !result.ok) ElMessage.error(`${zone.name}：${result.message || '导入失败'}`)
      else if (result && result.item && !result.item.usable) {
        ElMessage.warning(`${zone.name} 未入库：${result.item.rejectReason || result.item.wechatStatus}`)
      }
    }
    await loadPool()
    zones.value = zones.value.map((zone) => {
      const saved = pool.value.find((item) => item.apex === zone.name)
      return saved ? { ...zone, imported: true, usable: saved.usable, poolStatus: saved.status } : zone
    })
    ElMessage.success(`导入完成：可用 ${ok}，未入库 ${rejected}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导入失败')
    await loadPool()
  } finally {
    importing.value = false
  }
}

async function recheck(row: DomainPoolItem) {
  recheckingId.value = row.id
  try {
    const result = await poolApi.recheck(row.id)
    await loadPool()
    if (result.item && result.item.usable) ElMessage.success(`${row.apex} 检测正常，已可使用`)
    else ElMessage.warning(`${row.apex} 未入库：${(result.item && result.item.rejectReason) || result.message || '未通过'}`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '复检失败')
  } finally {
    recheckingId.value = 0
  }
}

async function remove(ids: number[]) {
  if (!ids.length) return
  try {
    await ElMessageBox.confirm(
      `将从域名池删除 ${ids.length} 个域名。本系统新建的解析会删掉；导入前就存在的解析会恢复成原来的内容和代理状态。已分配的客服或一级团队会改回原来的链接。Cloudflare 上的域名本身不会删除。`,
      '删除域名',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  removing.value = true
  try {
    const results = await poolApi.removeDomains(ids)
    const failed = results.filter((item) => !item.ok)
    await loadPool()
    if (failed.length) ElMessage.error(failed.map((item) => `${item.apex || item.id}：${item.message}`).join('；'))
    else ElMessage.success('已删除')
    poolSelection.value = []
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败')
  } finally {
    removing.value = false
  }
}

onMounted(() => {
  loadSettings().catch((error) => {
    ElMessage.error(error instanceof Error ? error.message : '读取设置失败')
  })
  loadPool()
})
</script>

<template>
  <div class="page">
    <div class="head">
      <h2>域名池</h2>
      <p>
        保存 Cloudflare API Token 后拉取账号里的域名，勾选导入。系统会把随机三级主机解析到访客前端，且只开 DNS（灰色云朵，关闭代理）。
        检测地址形如 https://hu3.x5b.example.com/ ，只有结果是「正常」才会成为可用入口。一级团队和客服可以直接使用，不用再单独授权。
      </p>
    </div>

    <el-card shadow="never" class="card">
      <h3>Cloudflare 与解析地址</h3>
      <p class="muted">
        Token 只存在服务器上。页面只显示末四位
        <template v-if="settings?.tokenConfigured">，当前{{ settings.tokenHint ? ` ${settings.tokenHint}` : '已配置' }}。</template>
        <template v-else>，当前未配置。</template>
      </p>
      <div class="form-row">
        <el-input v-model="token" show-password clearable placeholder="粘贴 Cloudflare API Token" />
        <el-button type="primary" :loading="savingSettings" @click="saveToken">保存 Token</el-button>
        <el-button :disabled="!settings?.tokenConfigured || savingSettings" @click="clearToken">清除</el-button>
      </div>
      <div class="form-row">
        <el-input v-model="visitorIp" placeholder="访客前端 IP，默认 191.124.5.95" />
        <el-button type="primary" plain :loading="savingSettings" @click="saveIp">保存 IP</el-button>
      </div>
      <p class="muted">当前解析目标 {{ settings?.visitorIp || '—' }}（{{ settings?.visitorIpSource || 'default' }}）</p>
    </el-card>

    <el-card shadow="never" class="card">
      <div class="card-head">
        <div>
          <h3>Cloudflare 域名</h3>
          <p class="muted">从已保存的 Token 拉取。勾选后导入，导入时自动做解析和微信检测。</p>
        </div>
        <div class="actions">
          <el-button :loading="loadingZones" @click="pullZones">拉取域名</el-button>
          <el-button type="primary" :loading="importing" :disabled="!selectedZoneCount" @click="importSelected">
            导入选中{{ selectedZoneCount ? `（${selectedZoneCount}）` : '' }}
          </el-button>
        </div>
      </div>
      <el-table
        v-loading="loadingZones"
        :data="zones"
        empty-text="还没有拉取"
        @selection-change="(rows: CloudflareZone[]) => (zoneSelection = rows)"
      >
        <el-table-column type="selection" width="48" />
        <el-table-column prop="name" label="域名" min-width="180" />
        <el-table-column prop="status" label="Cloudflare 状态" width="140" />
        <el-table-column label="池中状态" width="120">
          <template #default="{ row }">
            <span v-if="!row.imported">未导入</span>
            <span v-else>{{ row.usable ? '可用' : row.poolStatus || '已导入' }}</span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <el-card v-loading="loadingPool" shadow="never" class="card">
      <div class="card-head">
        <div>
          <h3>已导入</h3>
          <p class="muted">可单条删除，也可勾选后批量删除。未通过检测的域名会留在这里，并写明原因，但不能当入口。</p>
        </div>
        <el-button type="danger" plain :loading="removing" :disabled="!selectedPoolCount" @click="remove(poolSelection.map((item) => item.id))">
          删除选中{{ selectedPoolCount ? `（${selectedPoolCount}）` : '' }}
        </el-button>
      </div>
      <el-table :data="pool" empty-text="还没有导入域名" @selection-change="(rows: DomainPoolItem[]) => (poolSelection = rows)">
        <el-table-column type="selection" width="48" />
        <el-table-column prop="apex" label="域名" min-width="150" />
        <el-table-column label="检测主机" min-width="210">
          <template #default="{ row }">
            <span class="mono">{{ row.checkHost || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="检测结果" width="120">
          <template #default="{ row }">
            <el-tag :type="tagType(row)" effect="plain">{{ row.wechatStatus || '未检测' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="180">
          <template #default="{ row }">
            <span>{{ row.usable ? '可用' : (row.rejectReason || row.wechatDetail || '—') }}</span>
          </template>
        </el-table-column>
        <el-table-column label="使用者" min-width="140">
          <template #default="{ row }">{{ holder(row) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="150" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link :loading="recheckingId === row.id" @click="recheck(row)">复检</el-button>
            <el-button type="danger" link :disabled="removing" @click="remove([row.id])">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<style scoped>
.page {
  max-width: 1120px;
  margin: 0 auto;
}

.head {
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 6px;
  font-size: 22px;
}

h3 {
  margin: 0 0 4px;
  font-size: 16px;
}

.head p,
.muted {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
  line-height: 1.6;
}

.head p {
  font-size: 14px;
  max-width: 820px;
}

.card {
  margin-bottom: 16px;
  border-radius: 16px;
  border: 1px solid var(--hz-line);
}

.card-head,
.form-row,
.actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.card-head {
  margin-bottom: 12px;
  align-items: flex-start;
}

.form-row {
  margin-top: 12px;
  justify-content: flex-start;
}

.form-row .el-input {
  max-width: 420px;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
}

@media (max-width: 800px) {
  .card-head,
  .form-row,
  .actions {
    flex-direction: column;
    align-items: stretch;
  }

  .form-row .el-input {
    max-width: none;
  }
}
</style>
