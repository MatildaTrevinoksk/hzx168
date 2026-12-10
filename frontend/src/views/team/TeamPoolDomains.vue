<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as teamApi from '@/api/team'
import type { TeamDomain } from '@/types'
import { copyText } from '@/utils/chat'

const loading = ref(false)
const domains = ref<TeamDomain[]>([])
const unavailable = ref('')

const rows = computed(() => {
  const withLink = domains.value.filter((item) => item.chatUrl)
  const pending = domains.value.filter((item) => !item.chatUrl)
  return [...withLink, ...pending]
})

function assignee(row: TeamDomain) {
  if (row.auto) return row.agentName || '客服'
  return '全体客服轮询'
}

async function load() {
  loading.value = true
  unavailable.value = ''
  try {
    const list = await teamApi.fetchDomains()
    domains.value = list.filter((item) => item.source === 'pool')
  } catch (error) {
    const message = error instanceof Error ? error.message : '加载失败'
    unavailable.value = message.includes('404') || message.includes('Not Found') || message.includes('找不到')
      ? '域名接口还没就绪，域名池会在接口上线后显示。'
      : message
    domains.value = []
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
      <h2>域名池</h2>
      <p>检测通过的域名不用再授权，也不单独分配。全体客服按轮询共用，同一个域名可以重复分给多个客服。自动建站的入口只带随机前缀，例如 https://hu1.h16.example.com，没有路径后缀。</p>
    </div>

    <el-alert v-if="unavailable" type="warning" :closable="false" :title="unavailable" class="banner" />

    <el-card v-loading="loading" shadow="never" class="card">
      <el-table
        v-if="rows.length"
        :data="rows"
        empty-text="暂无域名池域名"
        :row-key="(row: TeamDomain) => `${row.domain}:${row.entryHost || ''}:${row.agentId || ''}`"
      >
        <el-table-column label="域名" min-width="220">
          <template #default="{ row }">
            <div class="domain">{{ row.domain }}</div>
            <div v-if="row.entryHost" class="muted">入口 {{ row.entryHost }}</div>
          </template>
        </el-table-column>
        <el-table-column label="分配给" min-width="180">
          <template #default="{ row }">{{ assignee(row) }}</template>
        </el-table-column>
        <el-table-column label="对话链接" min-width="260">
          <template #default="{ row }">
            <div v-if="row.chatUrl" class="link-cell">
              <span class="url">{{ row.chatUrl }}</span>
              <el-button type="primary" link @click="copyLink(row.chatUrl)">复制</el-button>
            </div>
            <span v-else class="muted">自动建站</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-else-if="!loading && !unavailable" class="empty">暂无域名池域名</div>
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

.banner {
  margin-bottom: 16px;
}

.card {
  border: 1px solid var(--hz-line);
  border-radius: 16px;
}

.domain {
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
