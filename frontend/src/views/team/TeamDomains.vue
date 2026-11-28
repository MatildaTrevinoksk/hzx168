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
const picks = ref<Record<string, number | null>>({})

const agents = computed(() => team.agents)

function assignedAgentId(domain: string) {
  return domains.value.find((item) => item.domain === domain)?.agentId ?? null
}

function otherDomainOf(agentId: number, current: string) {
  return domains.value.find((item) => item.agentId === agentId && item.domain !== current)?.domain || ''
}

async function load() {
  loading.value = true
  unavailable.value = ''
  try {
    if (!team.agents.length) await team.loadAgents().catch(() => {})
    const list = await teamApi.fetchDomains()
    domains.value = list
    const next: Record<string, number | null> = {}
    for (const item of list) next[item.domain] = item.agentId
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

async function assign(domain: string, agentId: number | null) {
  const current = assignedAgentId(domain)
  if (current === agentId) return
  if (agentId != null) {
    const occupied = otherDomainOf(agentId, domain)
    if (occupied) {
      try {
        await ElMessageBox.confirm(
          `该客服已绑定 ${occupied}，确定改绑到 ${domain}？原域名将空出，对话入口改为 https://${domain}。`,
          '改绑域名',
          { type: 'warning', confirmButtonText: '改绑', cancelButtonText: '取消' },
        )
      } catch {
        picks.value[domain] = current
        return
      }
    } else {
      try {
        await ElMessageBox.confirm(
          `分配后，该客服的对话入口将改为 https://${domain}，原来的 hzx168.cc 链接会失效且不跳转。确定分配？`,
          '分配域名',
          { type: 'warning', confirmButtonText: '分配', cancelButtonText: '取消' },
        )
      } catch {
        picks.value[domain] = current
        return
      }
    }
  } else {
    try {
      await ElMessageBox.confirm(
        `取消分配后，该客服的对话链接将恢复为原来的 hzx168.cc 地址。确定取消？`,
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
    domains.value = await teamApi.assignDomain({ domain, agentId })
    const next: Record<string, number | null> = { ...picks.value }
    for (const item of domains.value) next[item.domain] = item.agentId
    picks.value = next
    await team.loadAgents().catch(() => {})
    ElMessage.success(agentId != null ? '已分配' : '已取消分配')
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
      <p>把已解析到本系统的域名分配给客服后，对话入口改为该域名根地址，例如 https://ywbpkj.top，不再带 /c/账号。原来的 hzx168.cc 对话链接会失效且不跳转；取消分配后恢复原链接。一个域名只能分给一名客服，每名客服也只能绑一个。</p>
    </div>

    <el-alert v-if="unavailable" type="warning" :closable="false" :title="unavailable" class="banner" />

    <el-card v-loading="loading" shadow="never" class="card">
      <el-table v-if="domains.length" :data="domains" empty-text="暂无可用域名">
        <el-table-column label="域名" min-width="180">
          <template #default="{ row }">
            <div class="domain">{{ row.domain }}</div>
          </template>
        </el-table-column>
        <el-table-column label="分配给客服" min-width="220">
          <template #default="{ row }">
            <el-select
              :model-value="picks[row.domain] ?? null"
              clearable
              filterable
              placeholder="未分配"
              :disabled="savingDomain === row.domain"
              style="width: 100%"
              @update:model-value="(value: number | null) => assign(row.domain, value ?? null)"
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
