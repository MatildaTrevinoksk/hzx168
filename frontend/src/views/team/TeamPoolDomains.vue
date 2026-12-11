<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as teamApi from '@/api/team'
import { useTeamStore } from '@/stores/team'
import type { TeamAgentLink, TeamDomain } from '@/types'
import { copyText } from '@/utils/chat'

const team = useTeamStore()
const loading = ref(false)
const refreshing = ref(false)
const unavailable = ref('')
const domains = ref<TeamDomain[]>([])
const agentLinks = ref<TeamAgentLink[] | null>(null)
const REFRESH_MS = 60_000
let alive = true
let recheckEpoch = 0
let pendingGet: Promise<void> | null = null
let timer: number | undefined

// Older backends omit agentLinks. Pool sites then come back newest first, and
// the first chatUrl for an agent is the current host.
function currentLink(agentId: number) {
  const row = domains.value.find((item) => item.agentId === agentId && item.chatUrl)
  return row?.chatUrl || ''
}

const rows = computed(() => {
  if (agentLinks.value) {
    return agentLinks.value.map((item) => ({
      id: item.agentId,
      name: item.agentName || item.agentUsername,
      username: item.agentUsername,
      chatUrl: item.chatUrl || '',
    }))
  }
  return team.agents.map((agent) => ({
    id: agent.id,
    name: agent.csNickname || agent.name || agent.username,
    username: agent.username,
    chatUrl: currentLink(agent.id),
  }))
})

function failureText(error: unknown) {
  const message = error instanceof Error ? error.message : '更新失败'
  return message.includes('404') || message.includes('Not Found') || message.includes('找不到')
    ? '域名接口还没就绪，域名池会在接口上线后显示。'
    : message
}

function applyPage(page: { list: TeamDomain[]; agentLinks: TeamAgentLink[] | null }) {
  agentLinks.value = page.agentLinks
  domains.value = page.agentLinks ? [] : page.list.filter((item) => item.source === 'pool')
  unavailable.value = ''
}

function pull() {
  if (!pendingGet) {
    const epoch = recheckEpoch
    pendingGet = (async () => {
      await team.loadAgents()
      const page = await teamApi.fetchTeamDomains()
      if (!alive || epoch !== recheckEpoch) return
      applyPage(page)
    })().finally(() => {
      pendingGet = null
    })
  }
  return pendingGet
}

async function load() {
  loading.value = true
  try {
    await pull()
  } catch (error) {
    if (!alive) return
    unavailable.value = failureText(error)
    agentLinks.value = null
    domains.value = []
  } finally {
    if (alive) loading.value = false
  }
}

async function refreshNow() {
  if (refreshing.value) return
  refreshing.value = true
  const epoch = ++recheckEpoch
  try {
    const page = await teamApi.refreshTeamDomains()
    if (!alive || epoch !== recheckEpoch) return
    applyPage(page)
    ElMessage.success('已更新')
  } catch (error) {
    if (alive) ElMessage.error(failureText(error))
  } finally {
    if (alive && epoch === recheckEpoch) refreshing.value = false
  }
}

function refreshQuietly() {
  if (document.visibilityState === 'hidden' || refreshing.value) return
  void pull().catch(() => {})
}

function onVisible() {
  if (document.visibilityState === 'visible') refreshQuietly()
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

onMounted(() => {
  void load()
  timer = window.setInterval(refreshQuietly, REFRESH_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onBeforeUnmount(() => {
  alive = false
  if (timer) window.clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})
</script>

<template>
  <div class="page">
    <div class="intro">
      <div class="intro-head">
        <h2>域名池</h2>
        <el-button :loading="refreshing" @click="refreshNow">实时更新</el-button>
      </div>
      <p>每位客服一行，只显示当前可用的对话链接。</p>
    </div>

    <el-alert v-if="unavailable" type="warning" :closable="false" :title="unavailable" class="banner" />

    <el-card v-loading="loading" shadow="never" class="card">
      <el-table v-if="rows.length" :data="rows" class="desktop-table" empty-text="暂无客服" row-key="id">
        <el-table-column label="客服" min-width="180">
          <template #default="{ row }">
            <div class="name">{{ row.name }}</div>
            <div class="muted">{{ row.username }}</div>
          </template>
        </el-table-column>
        <el-table-column label="对话链接" min-width="280">
          <template #default="{ row }">
            <div v-if="row.chatUrl" class="link-cell">
              <span class="url">{{ row.chatUrl }}</span>
              <el-button type="primary" link @click="copyLink(row.chatUrl)">复制</el-button>
            </div>
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards">
        <div v-if="!rows.length && !loading && !unavailable" class="empty">暂无客服</div>
        <article v-for="row in rows" :key="row.id" class="agent-card">
          <div class="name">{{ row.name }}</div>
          <div class="muted">{{ row.username }}</div>
          <div class="card-label">对话链接</div>
          <div v-if="row.chatUrl" class="link-cell">
            <span class="url">{{ row.chatUrl }}</span>
            <el-button type="primary" link @click="copyLink(row.chatUrl)">复制</el-button>
          </div>
          <span v-else class="muted">—</span>
        </article>
      </div>

      <div v-if="!rows.length && !loading && !unavailable" class="empty desktop-empty">暂无客服</div>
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

.intro-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}

h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
}

.intro-head .el-button {
  flex: none;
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

.cards {
  display: none;
}

.agent-card {
  padding: 14px 0;
  border-bottom: 1px solid var(--hz-line);
}

.agent-card:first-child {
  padding-top: 4px;
}

.agent-card:last-child {
  border-bottom: 0;
  padding-bottom: 4px;
}

.card-label {
  margin-top: 10px;
  color: var(--hz-muted);
  font-size: 12px;
}

.empty {
  padding: 32px 16px;
  text-align: center;
}

@media (max-width: 800px) {
  .page {
    padding: 16px 12px 24px;
  }

  .desktop-table,
  .desktop-empty {
    display: none;
  }

  .cards {
    display: block;
  }
}
</style>
