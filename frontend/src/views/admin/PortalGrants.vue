<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import { fetchPortalTeams, setPortalGrant, type PortalTeamRow } from '@/api/portal'

const loading = ref(false)
const keyword = ref('')
const rows = ref<PortalTeamRow[]>([])
const saving = ref<number | null>(null)

async function load() {
  loading.value = true
  try {
    rows.value = await fetchPortalTeams(keyword.value.trim())
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    loading.value = false
  }
}

function onSearch() {
  load()
}

async function toggle(row: PortalTeamRow) {
  const next = !row.portalEnabled
  saving.value = row.id
  try {
    await setPortalGrant(row.id, next)
    row.portalEnabled = next
    ElMessage.success(next ? `已为 ${row.username} 开通入口部署` : `已关闭 ${row.username} 的入口部署`)
  } catch (e: any) {
    ElMessage.error(e?.message || '操作失败')
  } finally {
    saving.value = null
  }
}

function copyUrl(row: PortalTeamRow) {
  if (!row.chatSlug) return
  const url = `${location.origin}/c/${row.chatSlug}`
  const done = () => ElMessage.success('客服地址已复制')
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

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>入口部署授权</h2>
        <p>开启后，该团队可在「入口部署」中创建对外访问入口，入口打开直达对应客服。</p>
      </div>
    </div>

    <el-card shadow="never" class="panel">
      <div class="toolbar">
        <div class="toolbar-left">
          <el-input
            v-model="keyword"
            placeholder="搜索用户名或昵称"
            clearable
            class="search"
            @keyup.enter="onSearch"
            @clear="onSearch"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
          <el-button type="primary" @click="onSearch">搜索</el-button>
        </div>
        <el-button @click="load">刷新</el-button>
      </div>

      <el-table v-loading="loading" :data="rows" empty-text="暂无团队" class="desktop-table">
        <el-table-column label="团队" min-width="180">
          <template #default="{ row }">
            <div class="name">{{ row.nickname }}</div>
            <div class="mono">{{ row.username }}</div>
          </template>
        </el-table-column>
        <el-table-column label="客服标识" min-width="140">
          <template #default="{ row }">
            <span class="mono">{{ row.chatSlug || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="入口数量" width="100" align="center">
          <template #default="{ row }">{{ row.entryCount }}</template>
        </el-table-column>
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light">
              {{ row.status === 'enabled' ? '正常' : '停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="入口部署权限" width="140">
          <template #default="{ row }">
            <el-tag :type="row.portalEnabled ? 'success' : 'info'" effect="light">
              {{ row.portalEnabled ? '已开通' : '未开通' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="240" fixed="right">
          <template #default="{ row }">
            <el-button
              :type="row.portalEnabled ? 'danger' : 'primary'"
              link
              :loading="saving === row.id"
              @click="toggle(row)"
            >
              {{ row.portalEnabled ? '关闭权限' : '开通权限' }}
            </el-button>
            <el-button v-if="row.chatSlug" type="primary" link @click="copyUrl(row)">
              复制客服地址
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards" v-loading="loading">
        <el-empty v-if="!loading && !rows.length" description="暂无团队" />
        <el-card v-for="row in rows" :key="row.id" class="team-card" shadow="never">
          <div class="team-card-top">
            <strong>{{ row.nickname || row.username }}</strong>
            <el-tag :type="row.portalEnabled ? 'success' : 'info'" effect="light" size="small">
              {{ row.portalEnabled ? '已开通' : '未开通' }}
            </el-tag>
          </div>
          <p>账号：{{ row.username }}</p>
          <p>客服标识：{{ row.chatSlug || '—' }}</p>
          <p>入口数量：{{ row.entryCount }}</p>
          <p>状态：{{ row.status === 'enabled' ? '正常' : '停用' }}</p>
          <div class="team-card-actions">
            <el-button
              :type="row.portalEnabled ? 'danger' : 'primary'"
              :loading="saving === row.id"
              @click="toggle(row)"
            >
              {{ row.portalEnabled ? '关闭权限' : '开通权限' }}
            </el-button>
            <el-button v-if="row.chatSlug" type="primary" plain @click="copyUrl(row)">
              复制客服地址
            </el-button>
          </div>
        </el-card>
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.page {
  max-width: 1120px;
  width: 100%;
  margin: 0 auto;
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
.head p,
.team-card p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
}
.panel {
  border-radius: 16px;
  border: 1px solid var(--hz-line);
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.toolbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}
.search {
  max-width: 320px;
  width: 100%;
}
.name { font-weight: 600; }
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  color: #6b7c7c;
}
.cards { display: none; }
.team-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}
.team-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.team-card p { margin: 4px 0; }
.team-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
@media (max-width: 800px) {
  .desktop-table { display: none; }
  .cards { display: block; }
  .toolbar,
  .toolbar-left {
    flex-direction: column;
    align-items: stretch;
  }
  .search { max-width: none; }
}
</style>
