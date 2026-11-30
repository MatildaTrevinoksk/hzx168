<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as wallet from '@/api/wallet'
import type { SiteItem } from '@/api/wallet'

const loading = ref(false)
const items = ref<SiteItem[]>([])

const MODE_LABEL: Record<string, string> = { embed: '内嵌', standalone: '独立' }
const STATUS_LABEL: Record<string, string> = {
  creating: '建站中',
  active: '运行中',
  failed: '失败',
  deleted: '已删除',
}
const SSL_LABEL: Record<string, string> = {
  none: '无',
  pending: '签发中',
  active: '已启用',
  error: '失败',
}

async function load() {
  loading.value = true
  try {
    const r = await wallet.fetchMySites()
    items.value = r.items
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    loading.value = false
  }
}

async function rebuild(row: SiteItem) {
  try {
    const r = await wallet.rebuildSite(row.id)
    ElMessage[r.ok ? 'success' : 'warning'](r.ok ? '重建完成' : '重建失败：' + (r.error || ''))
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '重建失败')
  }
}

async function remove(row: SiteItem) {
  try {
    await ElMessageBox.confirm(
      `确定删除 ${row.domain} 的站点？Nginx 配置、站点目录和证书都会被清除，且不可恢复。`,
      '删除站点',
      { type: 'warning', confirmButtonText: '确认删除' },
    )
  } catch {
    return
  }
  try {
    await wallet.deleteSite(row.id)
    ElMessage.success('已删除')
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '删除失败')
  }
}

function openSite(row: SiteItem) {
  window.open(`https://${row.domain}`, '_blank', 'noopener')
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>我的站点</h1>
        <p class="sub">购买域名后系统自动建站，HTTPS 证书由 Let's Encrypt 签发</p>
      </div>
      <el-button @click="load">刷新</el-button>
    </header>

    <el-table v-loading="loading" :data="items" empty-text="还没购买域名">
      <el-table-column label="域名" min-width="180">
        <template #default="{ row }">
          <el-link type="primary" :underline="false" @click="openSite(row)">{{ row.domain }}</el-link>
        </template>
      </el-table-column>
      <el-table-column label="模式" width="90">
        <template #default="{ row }">{{ MODE_LABEL[row.mode] || row.mode }}</template>
      </el-table-column>
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag size="small" :type="row.status === 'active' ? 'success' : row.status === 'failed' ? 'danger' : 'warning'">
            {{ STATUS_LABEL[row.status] || row.status }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="HTTPS" width="100">
        <template #default="{ row }">
          <el-tag size="small" :type="row.ssl_status === 'active' ? 'success' : row.ssl_status === 'error' ? 'danger' : 'info'">
            {{ SSL_LABEL[row.ssl_status] || row.ssl_status }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="说明" min-width="200">
        <template #default="{ row }">
          <span class="err" v-if="row.error">{{ row.error }}</span>
          <span class="muted" v-else>{{ row.embed_url || '—' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="200" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openSite(row)">访问</el-button>
          <el-button size="small" @click="rebuild(row)">重建</el-button>
          <el-button size="small" type="danger" @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; flex-wrap: wrap; }
h1 { font-size: 18px; margin: 0 0 6px; }
.sub { margin: 0; color: #6b7c7c; font-size: 13px; }
.muted { color: #8a97a6; font-size: 12px; }
.err { color: #e2483d; font-size: 12px; }
</style>
