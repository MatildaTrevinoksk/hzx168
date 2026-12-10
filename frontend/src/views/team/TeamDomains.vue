<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as teamApi from '@/api/team'
import { useTeamStore } from '@/stores/team'
import type { TeamDomain } from '@/types'
import { copyText } from '@/utils/chat'

const team = useTeamStore()
const loading = ref(false)
const savingDomain = ref('')
const domains = ref<TeamDomain[]>([])
const unavailable = ref('')
const picks = ref<Record<string, number | 'team' | null>>({})

function pickOf(item: TeamDomain): number | 'team' | null {
  if (item.useForTeam) return 'team'
  return item.agentId
}

function entryLabel(domain: string) {
  const row = domains.value.find((item) => item.domain === domain)
  return `https://${row?.entryHost || domain}`
}

const agents = computed(() => team.agents)

function otherDomainOf(agentId: number | 'team', current: string) {
  if (agentId === 'team') {
    return domains.value.find((item) => item.useForTeam && item.domain !== current)?.domain || ''
  }
  return domains.value.find((item) => item.agentId === agentId && item.domain !== current)?.domain || ''
}

async function load() {
  loading.value = true
  unavailable.value = ''
  try {
    if (!team.agents.length) await team.loadAgents().catch(() => {})
    const list = await teamApi.fetchDomains()
    domains.value = list
    const next: Record<string, number | 'team' | null> = {}
    for (const item of list) next[item.domain] = pickOf(item)
    picks.value = next
  } catch (error) {
    const message = error instanceof Error ? error.message : '加载失败'
    unavailable.value = message.includes('404') || message.includes('Not Found') || message.includes('找不到')
      ? '域名接口还没就绪，分配能力会在接口上线后可用。'
      : message
    domains.value = []
  } finally {
    loading.value = false
  }
}

async function assign(domain: string, value: number | 'team' | null) {
  const current = picks.value[domain] ?? null
  if (current === value) return
  const useForTeam = value === 'team'
  const agentId = typeof value === 'number' ? value : null
  const poolRow = domains.value.find((item) => item.domain === domain)?.source === 'pool'
  const entry = entryLabel(domain)
  const who = useForTeam ? '一级团队' : '该客服'
  if (value != null) {
    const occupied = otherDomainOf(value, domain)
    const occupiedText = poolRow
      ? `${who}已绑定 ${occupied}，确定改绑到 ${domain}？原域名将空出，对话入口改为 ${entry}。`
      : `该客服已绑定 ${occupied}，确定改绑到 ${domain}？原域名将空出，对话入口改为 https://${domain}。`
    const freshText = poolRow
      ? `分配后，${who}的对话入口将改为 ${entry}。原来的 hzx168.cc/c/账号 链接仍然可以打开。确定分配？`
      : `分配后，该客服的对话入口将改为 https://${domain}，原来的 hzx168.cc 链接会失效且不跳转。确定分配？`
    try {
      await ElMessageBox.confirm(occupied ? occupiedText : freshText, occupied ? '改绑域名' : '分配域名', {
        type: 'warning',
        confirmButtonText: occupied ? '改绑' : '分配',
        cancelButtonText: '取消',
      })
    } catch {
      picks.value[domain] = current
      return
    }
  } else {
    try {
      await ElMessageBox.confirm(
        poolRow
          ? '取消分配后，对话链接恢复为原来的 hzx168.cc 地址，并且不会自动再领一个域名池域名。确定取消？'
          : '取消分配后，该客服的对话链接将恢复为原来的 hzx168.cc 地址。确定取消？',
        '取消分配',
        { type: 'warning', confirmButtonText: '取消分配', cancelButtonText: '返回' },
      )
    } catch {
      picks.value[domain] = current
      return
    }
  }
  savingDomain.value = domain
  try {
    domains.value = await teamApi.assignDomain({ domain, agentId, useForTeam })
    const next: Record<string, number | 'team' | null> = { ...picks.value }
    for (const item of domains.value) next[item.domain] = pickOf(item)
    picks.value = next
    await team.loadAgents().catch(() => {})
    await team.loadProfile().catch(() => {})
    ElMessage.success(value != null ? '已分配' : '已取消分配')
  } catch (error) {
    picks.value[domain] = current
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    savingDomain.value = ''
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
      <h2>我的域名</h2>
      <p>固定域名仍按原来的方式，分配给客服后入口是域名根地址。域名池里检测通过的域名不用再授权，也不单独分配：全体客服按轮询共用，同一个域名可以重复分给多个客服。自动建站的入口只带随机前缀，例如 https://hu1.h16.example.com，没有路径后缀。</p>
    </div>

    <el-alert v-if="unavailable" type="warning" :closable="false" :title="unavailable" class="banner" />

    <el-card v-loading="loading" shadow="never" class="card">
      <el-table
        v-if="domains.length"
        :data="domains"
        empty-text="暂无可用域名"
        :row-key="(row: TeamDomain) => `${row.source || 'legacy'}:${row.domain}:${row.entryHost || ''}:${row.agentId || ''}`"
      >
        <el-table-column label="域名" min-width="220">
          <template #default="{ row }">
            <div class="domain">{{ row.domain }}</div>
            <div v-if="row.source === 'pool' && row.entryHost" class="muted">入口 {{ row.entryHost }}</div>
          </template>
        </el-table-column>
        <el-table-column label="来源" width="100">
          <template #default="{ row }">{{ row.source === 'pool' ? '域名池' : '固定' }}</template>
        </el-table-column>
        <el-table-column label="分配给" min-width="220">
          <template #default="{ row }">
            <span v-if="row.shared">{{ row.auto ? (row.agentName || '客服') : '全体客服轮询' }}</span>
            <el-select
              v-else
              :model-value="picks[row.domain] ?? null"
              clearable
              filterable
              placeholder="未分配"
              :disabled="savingDomain === row.domain"
              style="width: 100%"
              @update:model-value="(value: number | 'team' | null) => assign(row.domain, value ?? null)"
            >
              <el-option
                v-for="agent in agents"
                :key="agent.id"
                :label="`${agent.csNickname || agent.name}（${agent.username}）`"
                :value="agent.id"
              />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="对话链接" min-width="260">
          <template #default="{ row }">
            <div v-if="row.chatUrl" class="link-cell">
              <span class="url">{{ row.chatUrl }}</span>
              <el-button type="primary" link @click="copyLink(row.chatUrl)">复制</el-button>
            </div>
            <span v-else-if="row.shared" class="muted">自动建站</span>
            <span v-else class="muted">分配后生成</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-else-if="!loading && !unavailable" class="empty">暂无可用域名</div>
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
