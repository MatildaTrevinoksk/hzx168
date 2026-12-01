<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import * as wallet from '@/api/wallet'
import { fetchTeamAgents } from '@/api/domain-shop'
import type { SiteItem, TeamAgent } from '@/api/wallet'

interface SiteRow extends SiteItem {
  agent_name?: string
}

const loading = ref(false)
const items = ref<SiteRow[]>([])
const agents = ref<TeamAgent[]>([])
const picked = ref<number[]>([])

const STATUS_LABEL: Record<string, string> = {
  pending: '待绑客服',
  ready: '待建站',
  creating: '建站中',
  active: '运行中',
  failed: '建站失败',
  offline: '已停用',
}
const SSL_LABEL: Record<string, string> = {
  none: '—',
  pending: '签发中',
  active: '已启用',
  error: '失败',
}

const pickedRows = computed(() => items.value.filter((x) => picked.value.includes(x.id)))
const allPicked = computed(() => items.value.length > 0 && picked.value.length === items.value.length)

function togglePick(id: number) {
  const i = picked.value.indexOf(id)
  if (i >= 0) picked.value.splice(i, 1)
  else picked.value.push(id)
}

function toggleAll() {
  picked.value = allPicked.value ? [] : items.value.map((x) => x.id)
}

async function load() {
  loading.value = true
  try {
    const [s, a] = await Promise.all([wallet.fetchMySites(), fetchTeamAgents().catch(() => ({ items: [] }))])
    items.value = s.items
    agents.value = a.items || []
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    loading.value = false
  }
}

// ---- 绑定客服 ----
const bind = reactive({
  visible: false,
  site: null as SiteRow | null,
  agentId: undefined as number | undefined,
  saving: false,
})

function openBind(row: SiteRow) {
  if (!agents.value.length) return ElMessage.warning('还没有客服，请先在「客服管理」添加')
  bind.site = row
  bind.agentId = row.chat_slug ? agents.value.find((x) => x.chatSlug === row.chat_slug)?.id : undefined
  bind.visible = true
}

async function saveBind() {
  if (!bind.site || !bind.agentId) return ElMessage.warning('请选择客服')
  bind.saving = true
  try {
    await wallet.bindSiteAgent(bind.site.id, bind.agentId)
    ElMessage.success('已绑定，可以点「建站」了')
    bind.visible = false
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '绑定失败')
  } finally {
    bind.saving = false
  }
}

// ---- 建站 ----
const building = ref<number | null>(null)

async function build(row: SiteRow) {
  if (!row.chat_slug) return ElMessage.warning('请先绑定客服')
  building.value = row.id
  ElMessage.info('正在建站，签发证书约 1-2 分钟…')
  try {
    const r = await wallet.buildSite(row.id)
    if (r.ok) ElMessage.success('建站成功，可以访问了')
    else ElMessage.warning('建站失败：' + (r.error || '未知原因'))
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '建站失败')
  } finally {
    building.value = null
  }
}

// ---- 停用 ----
async function stop(row: SiteRow) {
  try {
    await ElMessageBox.confirm(
      `确定停用 ${row.domain}？\n\nNginx 配置、站点目录和证书会被清除；域名记录保留，之后可重新建站。`,
      '停用站点',
      { type: 'warning', confirmButtonText: '确认停用' },
    )
  } catch {
    return
  }
  try {
    await wallet.deleteSite(row.id)
    ElMessage.success('已停用，可随时重新建站')
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '操作失败')
  }
}

// ---- 批量删站 ----
async function batchStop() {
  if (!picked.value.length) return ElMessage.warning('请先选择站点')
  const names = pickedRows.value.map((x) => x.domain)
  try {
    await ElMessageBox.confirm(
      `确定停用这 ${names.length} 个站点？\n\n${names.slice(0, 8).join('、')}${names.length > 8 ? ' 等' : ''}\n\n域名记录会保留。`,
      '批量停用',
      { type: 'warning', confirmButtonText: '确认停用' },
    )
  } catch {
    return
  }
  try {
    const r = await wallet.batchDeleteSites(picked.value)
    ElMessage.success(`已停用 ${r.deleted} 个，跳过 ${r.skipped} 个`)
    picked.value = []
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '操作失败')
  }
}

function copySiteUrl(row: SiteRow) {
  const url = `https://${row.domain}`
  const done = () => ElMessage.success('已复制 ' + url)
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

function openSite(row: SiteRow) {
  window.open(`https://${row.domain}`, '_blank', 'noopener')
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>我的站点</h1>
        <p class="sub">购买的域名都会出现在这里：先绑客服，再点「建站」，域名就直接打开客服页</p>
      </div>
      <div class="tools">
        <el-button @click="toggleAll">{{ allPicked ? '取消全选' : '全选' }}</el-button>
        <el-button type="danger" plain :disabled="!picked.length" @click="batchStop">
          批量删站 ({{ picked.length }})
        </el-button>
        <el-button @click="load">刷新</el-button>
      </div>
    </header>

    <el-table v-loading="loading" :data="items" empty-text="还没有域名，去「域名商城」买一个">
      <el-table-column width="46">
        <template #default="{ row }">
          <el-checkbox :model-value="picked.includes(row.id)" @change="togglePick(row.id)" />
        </template>
      </el-table-column>

      <el-table-column label="域名" min-width="210">
        <template #default="{ row }">
          <div class="domain-cell">
            <el-link
              type="primary"
              :underline="false"
              :disabled="row.status === 'offline'"
              @click="openSite(row)"
            >
              {{ row.domain }}
            </el-link>
            <el-tooltip content="复制站点链接" placement="top" :show-after="300">
              <el-button link size="small" class="copy-btn" @click.stop="copySiteUrl(row)">
                <el-icon><CopyDocument /></el-icon>
              </el-button>
            </el-tooltip>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="绑定客服" min-width="170">
        <template #default="{ row }">
          <span v-if="row.agent_name">{{ row.agent_name }}</span>
          <span v-else-if="row.chat_slug" class="mono">{{ row.chat_slug }}</span>
          <span v-else class="muted">未绑定</span>
        </template>
      </el-table-column>

      <el-table-column label="客服链接" min-width="210">
        <template #default="{ row }">
          <el-link v-if="row.embed_url" type="primary" :underline="false" :href="row.embed_url" target="_blank">
            {{ row.embed_url }}
          </el-link>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>

      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag
            size="small"
            :type="row.status === 'active' ? 'success'
              : row.status === 'failed' ? 'danger'
              : row.status === 'offline' ? 'info'
              : 'warning'"
          >
            {{ STATUS_LABEL[row.status] || row.status }}
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column label="HTTPS" width="90">
        <template #default="{ row }">
          <el-tag size="small" :type="row.ssl_status === 'active' ? 'success' : row.ssl_status === 'error' ? 'danger' : 'info'">
            {{ SSL_LABEL[row.ssl_status] || row.ssl_status }}
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column label="错误" min-width="160">
        <template #default="{ row }">
          <span class="err" v-if="row.error">{{ row.error }}</span>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="250" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openBind(row)">
            {{ row.chat_slug ? '换客服' : '绑定客服' }}
          </el-button>
          <el-button
            size="small"
            type="primary"
            :loading="building === row.id"
            :disabled="!row.chat_slug || row.status === 'offline'"
            @click="build(row)"
          >
            {{ row.status === 'active' ? '重建' : '建站' }}
          </el-button>
          <el-button v-if="row.status !== 'offline'" size="small" type="danger" @click="stop(row)">停用</el-button>
          <el-button v-else size="small" disabled plain>已停用</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="bind.visible" :title="bind.site?.chat_slug ? '更换客服' : '绑定客服'" width="440px">
      <p class="muted" style="margin-top: 0">{{ bind.site?.domain }}</p>
      <el-select v-model="bind.agentId" placeholder="选择客服" style="width: 100%">
        <el-option v-for="a in agents" :key="a.id" :label="a.name" :value="a.id">
          <span>{{ a.name }}</span>
          <span class="opt-url">{{ a.chatUrl }}</span>
        </el-option>
      </el-select>
      <p class="muted">绑定后点「建站」，这个域名打开就直接是这个客服的对话页。</p>
      <template #footer>
        <el-button @click="bind.visible = false">取消</el-button>
        <el-button type="primary" :loading="bind.saving" @click="saveBind">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; flex-wrap: wrap; }
h1 { font-size: 18px; margin: 0 0 6px; }
.sub { margin: 0; color: #6b7c7c; font-size: 13px; }
.tools { display: flex; gap: 8px; }
.domain-cell { display: flex; align-items: center; gap: 6px; }
.copy-btn { padding: 0 2px; color: #8a97a6; }
.copy-btn:hover { color: #0b6e64; }
.muted { color: #8a97a6; font-size: 12px; }
.mono { font-family: ui-monospace, monospace; font-size: 12px; }
.err { color: #e2483d; font-size: 12px; }
.opt-url { float: right; color: #8a97a6; font-size: 12px; margin-left: 12px; }
</style>
