<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as deployApi from '@/api/deploy'
import type { OnePriceDomain } from '@/api/deploy'

const loading = ref(false)
const keyword = ref('')
const page = ref(1)
const pageSize = 50
const total = ref(0)
const items = ref<OnePriceDomain[]>([])
const checking = ref(false)
const checkMap = ref<Record<string, any>>({})
const showAll = ref(false)
const balance = ref<any>(null)
const recharge = ref<any>(null)
const balanceLoading = ref(false)

async function loadBalance() {
  balanceLoading.value = true
  try {
    const r = await deployApi.fetchJuyuBalance()
    balance.value = r.balance
    recharge.value = r.recharge
  } catch (e: any) {
    ElMessage.warning('余额查询失败：' + (e?.message || '未知'))
  } finally {
    balanceLoading.value = false
  }
}

function openRecharge() {
  if (recharge.value?.userCenter) window.open(recharge.value.userCenter, '_blank', 'noopener')
}

/** 默认只显示国际注册商（后端已标记 registrar.ok） */
const visibleItems = computed(() => {
  if (showAll.value) return items.value
  return items.value.filter((it) => !it.registrar || it.registrar.ok !== false)
})

const hiddenCount = computed(() => items.value.length - visibleItems.value.length)

async function load() {
  loading.value = true
  try {
    const r = await deployApi.searchOnePriceDomains({ page: page.value, keyword: keyword.value.trim() })
    items.value = r.items || []
    total.value = r.total || 0
  } catch (e: any) {
    ElMessage.error(e?.message || '查询失败')
  } finally {
    loading.value = false
  }
}

function search() {
  page.value = 1
  load()
}

function changePage(p: number) {
  page.value = p
  load()
}

async function checkCurrentPage() {
  const domains = visibleItems.value.map((x) => x.domain)
  if (!domains.length) return
  checking.value = true
  try {
    const r = await deployApi.checkDomains(domains)
    checkMap.value = { ...checkMap.value, ...r }
    ElMessage.success('检测完成')
  } catch (e: any) {
    ElMessage.error(e?.message || '检测失败')
  } finally {
    checking.value = false
  }
}

function wxLabel(d: string) {
  const c = checkMap.value[d]
  if (!c || !c.wechat) return '—'
  return c.wechat.ok ? '未拦截' : '已拦截'
}
function regLabel(d: string) {
  const c = checkMap.value[d]
  if (!c || !c.registrar) return '—'
  return c.registrar.registrar || c.registrar.reason || '—'
}
function dnsLabel(d: string) {
  const c = checkMap.value[d]
  if (!c || !c.dns) return '—'
  return c.dns.ok ? '正常' : '无解析'
}

function openDomain(row: OnePriceDomain) {
  window.open(row.url, '_blank', 'noopener')
}

async function autoCheck() {
  const domains = visibleItems.value.map((x) => x.domain)
  if (!domains.length) return
  checking.value = true
  try {
    const r = await deployApi.checkDomains(domains)
    checkMap.value = { ...checkMap.value, ...r }
  } catch (e: any) {
    console.warn('自动检测失败', e?.message)
  } finally {
    checking.value = false
  }
}

onMounted(async () => {
  loadBalance()
  await load()
  await autoCheck()
})
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>一口价域名</h1>
        <p class="sub">
          已按规则筛选：<b>.com</b> · <b>到期≥7天</b> · 长度不限 ·
          注册商/微信/被墙需点「检测本页」逐条核验
        </p>
      </div>
      <div class="tools">
        <el-input
          v-model="keyword"
          placeholder="搜索域名关键词"
          clearable
          style="width: 220px"
          @keyup.enter="search"
        />
        <el-button type="primary" @click="search">查询</el-button>
        <el-button @click="load">刷新</el-button>
        <el-button :loading="checking" @click="checkCurrentPage">检测本页</el-button>
        <el-switch v-model="showAll" active-text="显示全部" style="margin-left: 8px" />
      </div>
    </header>

    <el-card shadow="never" class="balance-card" v-loading="balanceLoading">
      <div class="bal-row">
        <div class="bal-item">
          <span class="bal-label">聚域余额</span>
          <span class="bal-value">{{ balance ? (balance.total ?? 0) : '—' }}<small>元</small></span>
        </div>
        <div class="bal-item">
          <span class="bal-label">可用</span>
          <span class="bal-value ok">{{ balance ? (balance.available ?? 0) : '—' }}</span>
        </div>
        <div class="bal-item">
          <span class="bal-label">冻结</span>
          <span class="bal-value">{{ balance ? (balance.frozen ?? 0) : '—' }}</span>
        </div>
        <div class="bal-item">
          <span class="bal-label">待结算</span>
          <span class="bal-value">{{ balance ? (balance.pending ?? 0) : '—' }}</span>
        </div>
        <div class="bal-item">
          <span class="bal-label">积分</span>
          <span class="bal-value">{{ balance ? (balance.points ?? 0) : '—' }}</span>
        </div>
        <div class="bal-item">
          <span class="bal-label">账号</span>
          <span class="bal-value small">{{ balance?.uid || '—' }}</span>
        </div>
        <div class="bal-actions">
          <el-button size="small" @click="loadBalance">刷新余额</el-button>
          <el-button size="small" type="primary" @click="openRecharge">去聚域充值</el-button>
        </div>
      </div>
      <p class="bal-hint" v-if="recharge">{{ recharge.hint }}</p>
    </el-card>

    <el-card shadow="never" class="panel">
      <div class="toolbar">
        <span class="muted">
          第 {{ page }} 页 · 符合规则 {{ visibleItems.length }} 条
          <template v-if="hiddenCount > 0">（已隐藏 {{ hiddenCount }} 条国内注册商）</template>
        </span>
        <span class="muted">每次查询约 10~15 秒</span>
      </div>

      <el-table v-loading="loading" :data="visibleItems" empty-text="暂无符合规则的域名" class="desktop-table" :default-sort="{ prop: 'price', order: 'ascending' }">
        <el-table-column label="域名" min-width="200">
          <template #default="{ row }">
            <el-link type="primary" :underline="false" @click="openDomain(row)">{{ row.domain }}</el-link>
          </template>
        </el-table-column>
        <el-table-column label="价格" width="110" prop="price" sortable>
          <template #default="{ row }">
            <span class="price">{{ row.price }}<small>元</small></span>
          </template>
        </el-table-column>
        <el-table-column label="权重" width="80" prop="weight" />
        <el-table-column label="建站/收录" min-width="280" prop="info" />
        <el-table-column label="注册商" min-width="160">
          <template #default="{ row }">{{ regLabel(row.domain) }}</template>
        </el-table-column>
        <el-table-column label="微信" width="90">
          <template #default="{ row }">{{ wxLabel(row.domain) }}</template>
        </el-table-column>
        <el-table-column label="解析" width="90">
          <template #default="{ row }">{{ dnsLabel(row.domain) }}</template>
        </el-table-column>
        <el-table-column label="卖家" width="110" prop="seller" />
        <el-table-column label="到期" width="120" prop="expireAt" />
      </el-table>

      <div class="cards" v-loading="loading">
        <el-empty v-if="!loading && !visibleItems.length" description="暂无符合规则的域名" />
        <el-card v-for="row in visibleItems" :key="row.id" class="item-card" shadow="never">
          <div class="item-top">
            <strong>{{ row.domain }}</strong>
            <span class="price">{{ row.price }}元</span>
          </div>
          <p class="muted">权重 {{ row.weight }} · 到期 {{ row.expireAt }}</p>
          <p class="muted">{{ row.info }}</p>
          <el-button size="small" type="primary" plain @click="openDomain(row)">打开域名页</el-button>
        </el-card>
      </div>

      <div class="pager">
        <el-pagination
          layout="prev, pager, next"
          :current-page="page"
          :page-size="pageSize"
          :total="Math.min(total, 200)"
          :pager-count="7"
          @current-change="changePage"
        />
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.head {
  display: flex; align-items: flex-start; justify-content: space-between;
  gap: 16px; margin-bottom: 16px; flex-wrap: wrap;
}
h1 { font-size: 18px; margin: 0 0 6px; }
.sub { margin: 0; color: #6b7c7c; font-size: 13px; }
.tools { display: flex; gap: 8px; align-items: center; }
.panel { border-radius: 12px; }
.balance-card { border-radius: 12px; margin-bottom: 14px; }
.bal-row { display: flex; align-items: center; gap: 26px; flex-wrap: wrap; }
.bal-item { display: flex; flex-direction: column; gap: 2px; }
.bal-label { font-size: 12px; color: #8a97a6; }
.bal-value { font-size: 20px; font-weight: 600; color: #1f2d3d; }
.bal-value.ok { color: #2aa76a; }
.bal-value.small { font-size: 14px; }
.bal-value small { font-size: 12px; margin-left: 2px; color: #8a97a6; }
.bal-actions { margin-left: auto; display: flex; gap: 8px; }
.bal-hint { margin: 10px 0 0; font-size: 12px; color: #8a97a6; }
.toolbar {
  display: flex; align-items: center; justify-content: space-between;
  gap: 12px; margin-bottom: 12px; flex-wrap: wrap;
}
.muted { color: #8a97a6; font-size: 12.5px; }
.price { color: #e2483d; font-weight: 600; }
.price small { font-size: 11px; margin-left: 2px; }
.pager { display: flex; justify-content: center; margin-top: 16px; }
.cards { display: none; }
.item-card { margin-bottom: 10px; }
.item-top { display: flex; justify-content: space-between; align-items: center; }
@media (max-width: 900px) {
  .desktop-table { display: none; }
  .cards { display: block; }
}
</style>
