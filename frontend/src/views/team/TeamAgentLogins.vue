<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useTeamStore } from '@/stores/team'
import type { Agent } from '@/types'
import { copyText } from '@/utils/chat'

const team = useTeamStore()
const loading = ref(false)

function operatorLink(row: Agent): string {
  if (row.operatorUrl) return row.operatorUrl
  if (row.operatorCode) return `${window.location.origin}/hw/${encodeURIComponent(row.operatorCode)}`
  return ''
}

function agentLabel(row: Agent) {
  return row.csNickname || row.name || row.username
}

async function load() {
  loading.value = true
  try {
    if (!team.profile) await team.loadProfile().catch(() => {})
    await team.loadAgents()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载客服失败')
  } finally {
    loading.value = false
  }
}

async function copyLink(url: string) {
  if (!url) return
  try {
    await copyText(url)
    ElMessage.success('链接已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="intro">
      <h2>话务页登录地址</h2>
      <p>每名客服用自己的登录账号打开下面的地址，进入话务页。地址在每行右侧，可以直接复制。</p>
    </div>

    <el-card v-loading="loading" shadow="never" class="card">
      <el-table v-if="team.agents.length" :data="team.agents" empty-text="暂无客服" row-key="id">
        <el-table-column label="客服" min-width="180">
          <template #default="{ row }">
            <div class="name">{{ agentLabel(row) }}</div>
            <div class="muted">{{ row.username }}</div>
          </template>
        </el-table-column>
        <el-table-column label="话务页登录地址" min-width="280">
          <template #default="{ row }">
            <div v-if="operatorLink(row)" class="link-cell">
              <span class="url" :title="operatorLink(row)">{{ operatorLink(row) }}</span>
              <el-button type="primary" link @click="copyLink(operatorLink(row))">复制</el-button>
            </div>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-else-if="!loading" class="empty">暂无客服</div>
    </el-card>
  </div>
</template>

<style scoped>
.page {
  max-width: 960px;
  margin: 0 auto;
  width: 100%;
  padding: 8px 8px 24px;
}

.intro {
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 6px;
  font-size: 18px;
  font-weight: 700;
}

.intro p,
.muted,
.empty {
  color: var(--hz-muted);
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}

.card {
  border: 1px solid var(--hz-line);
  border-radius: 16px;
}

.name {
  font-weight: 650;
  color: var(--hz-ink);
}

.link-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.url {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.empty {
  padding: 32px 16px;
  text-align: center;
}

@media (max-width: 800px) {
  .page {
    padding: 16px 12px 24px;
  }
}
</style>
