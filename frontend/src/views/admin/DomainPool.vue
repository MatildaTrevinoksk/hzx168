
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as poolApi from '@/api/domain-pool'
import type { CloudflareZone, DomainPoolItem, DomainPoolSettings } from '@/api/domain-pool'
import { ADMIN_PATH } from '@/config'

const settings = ref<DomainPoolSettings | null>(null)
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
const removingContinue = ref(false)
const syncingExpiry = ref(false)
const recheckingId = ref(0)
const recheckingAll = ref(false)
const recheckAllDone = ref(0)
const recheckAllTotal = ref(0)

const selectedZoneCount = computed(() => zoneSelection.value.length)
const selectedPoolCount = computed(() => poolSelection.value.length)
const continueCount = computed(() => pool.value.filter((item) => item.wechatState === 'continue' || item.wechatStatus === '继续访问').length)
const tokenMissing = computed(() => settings.value != null && !settings.value.token)

function tagType(row: DomainPoolItem) {
  if (row.usable) return 'success'
  if (row.wechatState === 'continue') return 'warning'
  if (row.wechatState === 'blocked') return 'danger'
  return 'info'
}

function holder(row: DomainPoolItem) {
  if (row.status === 'discarded') return '已废弃'
  if (row.usable) return '全体客服轮询'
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

async function recheckAll() {
  const rows = pool.value.slice()
  if (!rows.length) {
    ElMessage.warning('还没有导入域名')
    return
  }
  recheckingAll.value = true
  recheckAllDone.value = 0
  recheckAllTotal.value = rows.length
  let ok = 0
  let bad = 0
  const errors: string[] = []
  try {
    for (const row of rows) {
      recheckingId.value = row.id
      try {
        const result = await poolApi.recheck(row.id)
        if (result && result.item && result.item.usable) ok += 1
        else bad += 1
      } catch (error) {
        errors.push(`${row.apex}：${error instanceof Error ? error.message : '复检失败'}`)
      }
      recheckAllDone.value += 1
    }
    await loadPool()
    const text = `全部复检完成：共 ${rows.length} 个，正常 ${ok}，未通过 ${bad}` + (errors.length ? `，失败 ${errors.length}（${errors.join('；')}）` : '')
    if (bad || errors.length) ElMessage.warning(text)
    else ElMessage.success(text)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '全部复检失败')
    await loadPool()
  } finally {
    recheckingId.value = 0
    recheckingAll.value = false
  }
}


function formatExpiry(value?: string | null) {
  if (!value) return '—'
  const dt = new Date(value)
  if (Number.isNaN(dt.getTime())) return '—'
  const yyyy = dt.getFullYear()
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  const days = Math.ceil((dt.getTime() - Date.now()) / (24 * 60 * 60 * 1000))
  if (days <= 0) return `${yyyy}-${mm}-${dd}（已到期）`
  return `${yyyy}-${mm}-${dd}（剩${days}天）`
}

function expiryTagType(value?: string | null) {
  if (!value) return 'info'
  const dt = new Date(value)
  if (Number.isNaN(dt.getTime())) return 'info'
  const days = Math.ceil((dt.getTime() - Date.now()) / (24 * 60 * 60 * 1000))
  if (days <= 0) return 'danger'
  if (days <= 14) return 'warning'
  return 'success'
}

async function removeContinueAll() {
  if (!continueCount.value) {
    ElMessage.info('当前没有继续访问域名')
    return
  }
  try {
    await ElMessageBox.confirm(
      `确定要一键删除当前 ${continueCount.value} 个「继续访问」域名吗？将同时清理它们在 Cloudflare 的相关解析记录。`,
      '一键删除继续访问域名',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  removingContinue.value = true
  try {
    const res = await poolApi.removeContinueDomains()
    await loadPool()
    ElMessage.success(`已删除 ${res.removedCount} 个继续访问域名`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败')
  } finally {
    removingContinue.value = false
  }
}

async function syncExpiry() {
  syncingExpiry.value = true
  try {
    const res = await poolApi.syncExpiryDates(false)
    await loadPool()
    ElMessage.success(`已同步 ${res.updated}/${res.total} 个域名到期时间`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '同步失败')
  } finally {
    syncingExpiry.value = false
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
        勾选 Cloudflare 账号里的域名并导入。入库按顺序检测随机三级主机、它的二级、再检测根域名。
        只要其中一级是「正常」就入库；「停止访问」和「继续访问」不算通过，但后面仍有「正常」也可以入库。
        三级、二级、根域名全部是停止访问或继续访问才不入库。检测失败不算正常。
        入库后全体客服轮询共用，不需要再授权，也不单独分配。建站只加随机前缀，例如 https://hu1.h16.example.com，不加路径。
        已建的三级主机后来变成停止访问时，会再查二级；二级也是停止访问就再查根域名。根域名仍正常就继续用，并且改在根域名上建站。三级、二级、根域名都不正常才废弃。
        解析仍是 DNS-only（灰色云朵）A 记录，指向访客前端。入库时就为固定的二级标签申请 *.二级.根域名 证书，预热和建站不再现场申请。证书装好并且 https 能打开之后，才会把链接交给客服。每分钟会给还没有可用站点的客服补一个。
      </p>
    </div>

    <el-alert v-if="tokenMissing" type="warning" :closable="false" class="banner">
      请先到
      <RouterLink :to="`${ADMIN_PATH}/settings`">设置</RouterLink>
      保存 Cloudflare API Token，再回来拉取域名。
    </el-alert>

    <el-card shadow="never" class="card">
      <h3>解析地址</h3>
      <p class="muted">导入后的三级主机指向这个访客前端 IP。</p>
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
        <div class="actions">
          <el-button plain :loading="syncingExpiry" :disabled="removing || !pool.length" @click="syncExpiry">
            同步到期时间
          </el-button>
          <el-button type="warning" plain :loading="removingContinue" :disabled="removing || !continueCount" @click="removeContinueAll">
            一键删除继续访问域名{{ continueCount ? `（${continueCount}）` : '' }}
          </el-button>
          <el-button type="primary" plain :loading="recheckingAll" :disabled="removing || !pool.length" @click="recheckAll">
            全部复检{{ recheckingAll ? `（${recheckAllDone}/${recheckAllTotal}）` : '' }}
          </el-button>
          <el-button type="danger" plain :loading="removing" :disabled="!selectedPoolCount" @click="remove(poolSelection.map((item) => item.id))">
          删除选中{{ selectedPoolCount ? `（${selectedPoolCount}）` : '' }}
        </el-button>
        </div>
      </div>
      <el-table :data="pool" empty-text="还没有导入域名" @selection-change="(rows: DomainPoolItem[]) => (poolSelection = rows)">
        <el-table-column type="selection" width="48" />
        <el-table-column prop="apex" label="域名" min-width="150" />
        <el-table-column label="检测主机" min-width="210">
          <template #default="{ row }">
            <span v-if="row.admittedLevel === 'root'" class="mono">根域名通过</span>
            <span v-else class="mono">{{ row.checkHost || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="证书" width="120">
          <template #default="{ row }">
            <span v-if="row.httpsReady">可用</span>
            <span v-else-if="row.httpsStatus === 'issued'">待安装</span>
            <span v-else-if="row.httpsStatus === 'pending'">准备中</span>
            <span v-else-if="row.httpsStatus === 'failed'">失败</span>
            <span v-else-if="row.usable">未准备</span>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column label="到期时间" min-width="175">
          <template #default="{ row }">
            <el-tag v-if="row.expiresAt" :type="expiryTagType(row.expiresAt)" effect="plain" size="small">
              {{ formatExpiry(row.expiresAt) }}
            </el-tag>
            <span v-else class="muted">—</span>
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

.head,
.banner {
  margin-bottom: 16px;
}

.banner :deep(a) {
  color: var(--hz-primary-deep, #0b6e64);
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

