<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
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
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载失败')
  } finally {
    loading.value = false
  }
}

async function onGrantChange(row: PortalTeamRow, value: unknown) {
  const next = Boolean(value)
  if (next === row.portalEnabled) return
  if (!next) {
    try {
      await ElMessageBox.confirm(
        `关闭「${row.username}」的入口部署权限后，该团队将不能再创建和管理入口。确定关闭？`,
        '关闭入口部署权限',
        { type: 'warning', confirmButtonText: '关闭权限', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  saving.value = row.id
  try {
    const result = await setPortalGrant(row.id, next)
    row.portalEnabled = result.enabled
    ElMessage.success(next ? `已为 ${row.username} 开通入口部署` : `已关闭 ${row.username} 的入口部署`)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '操作失败')
  } finally {
    saving.value = null
  }
}

function copyUrl(row: PortalTeamRow) {
  if (!row.chatSlug) return
  const url = `${location.origin}/c/${row.chatSlug}`
  navigator.clipboard.writeText(url).then(
    () => ElMessage.success('客服地址已复制'),
    () => ElMessage.error('复制失败'),
  )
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
            @keyup.enter="load"
            @clear="load"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
          <el-button type="primary" @click="load">搜索</el-button>
        </div>
        <el-button @click="load">刷新</el-button>
      </div>

      <el-table :data="rows" v-loading="loading" empty-text="暂无团队" class="desktop-table">
        <el-table-column label="团队" min-width="180">
          <template #default="{ row }">
            <div class="name">{{ row.nickname }}</div>
            <div class="sub">{{ row.username }}</div>
          </template>
        </el-table-column>
        <el-table-column label="客服标识" min-width="140">
          <template #default="{ row }">{{ row.chatSlug || '—' }}</template>
        </el-table-column>
        <el-table-column label="入口数量" width="110">
          <template #default="{ row }">{{ row.entryCount }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light">
              {{ row.status === 'enabled' ? '已启用' : '已停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="入口部署权限" width="140">
          <template #default="{ row }">
            <el-switch
              :model-value="row.portalEnabled"
              :disabled="saving === row.id"
              @change="onGrantChange(row, $event)"
            />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.chatSlug" type="primary" link @click="copyUrl(row)">复制客服地址</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards" v-loading="loading">
        <el-empty v-if="!loading && !rows.length" description="暂无团队" />
        <el-card v-for="row in rows" :key="row.id" class="team-card" shadow="never">
          <div class="team-card-top">
            <strong>{{ row.nickname }}</strong>
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light" size="small">
              {{ row.status === 'enabled' ? '已启用' : '已停用' }}
            </el-tag>
          </div>
          <p>用户名：{{ row.username }}</p>
          <p>客服标识：{{ row.chatSlug || '—' }}</p>
          <p>入口数量：{{ row.entryCount }}</p>
          <div class="grant-row">
            <span>入口部署权限</span>
            <el-switch
              :model-value="row.portalEnabled"
              :disabled="saving === row.id"
              @change="onGrantChange(row, $event)"
            />
          </div>
          <div v-if="row.chatSlug" class="team-card-actions">
            <el-button type="primary" plain @click="copyUrl(row)">复制客服地址</el-button>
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
.team-card p,
.sub {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
}

.name {
  color: var(--hz-ink);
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

.cards {
  display: none;
}

.team-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}

.team-card-top,
.grant-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.team-card-top {
  margin-bottom: 8px;
}

.team-card p {
  margin: 4px 0;
}

.grant-row {
  padding: 8px 0;
  border-top: 1px solid var(--hz-line);
  margin-top: 8px;
}

.team-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

@media (max-width: 800px) {
  .desktop-table {
    display: none;
  }

  .cards {
    display: block;
  }

  .toolbar,
  .toolbar-left {
    flex-direction: column;
    align-items: stretch;
  }

  .search {
    max-width: none;
  }
}
</style>
