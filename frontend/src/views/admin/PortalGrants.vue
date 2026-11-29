<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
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
  navigator.clipboard.writeText(url).then(
    () => ElMessage.success('客服地址已复制'),
    () => ElMessage.error('复制失败'),
  )
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>入口部署授权</h1>
        <p class="sub">开启后，该团队可在「入口部署」中创建对外访问入口，入口打开直达对应客服。</p>
      </div>
      <div class="tools">
        <el-input
          v-model="keyword"
          placeholder="搜索用户名或昵称"
          clearable
          style="width: 220px"
          @keyup.enter="load"
          @clear="load"
        />
        <el-button @click="load">刷新</el-button>
      </div>
    </header>

    <el-table v-loading="loading" :data="rows" empty-text="暂无团队">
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
      <el-table-column label="操作" width="200" fixed="right">
        <template #default="{ row }">
          <el-button
            :type="row.portalEnabled ? 'danger' : 'primary'"
            plain
            :loading="saving === row.id"
            @click="toggle(row)"
          >
            {{ row.portalEnabled ? '关闭权限' : '开通权限' }}
          </el-button>
          <el-button v-if="row.chatSlug" link @click="copyUrl(row)">复制客服地址</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
h1 { font-size: 18px; margin: 0 0 6px; }
.sub { margin: 0; color: #6b7c7c; font-size: 13px; }
.tools { display: flex; gap: 8px; align-items: center; }
.name { font-weight: 600; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; color: #6b7c7c; }
</style>
