<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as deployApi from '@/api/deploy'
import type { OnePriceDomain } from '@/api/deploy'

const loading = ref(false)
const keyword = ref('')
const page = ref(1)
const pageSize = 50
const total = ref(0)
const items = ref<OnePriceDomain[]>([])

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

function openDomain(row: OnePriceDomain) {
  window.open(row.url, '_blank', 'noopener')
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>一口价域名</h1>
        <p class="sub">数据来自聚域网（juyu.com）实时列表，价格以对方页面为准</p>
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
      </div>
    </header>

    <el-card shadow="never" class="panel">
      <div class="toolbar">
        <span class="muted">共 {{ total.toLocaleString() }} 个一口价域名，当前第 {{ page }} 页</span>
        <span class="muted">每次查询约 10~15 秒</span>
      </div>

      <el-table v-loading="loading" :data="items" empty-text="暂无数据" class="desktop-table">
        <el-table-column label="域名" min-width="200">
          <template #default="{ row }">
            <el-link type="primary" :underline="false" @click="openDomain(row)">{{ row.domain }}</el-link>
          </template>
        </el-table-column>
        <el-table-column label="价格" width="110">
          <template #default="{ row }">
            <span class="price">{{ row.price }}<small>元</small></span>
          </template>
        </el-table-column>
        <el-table-column label="权重" width="80" prop="weight" />
        <el-table-column label="建站/收录" min-width="280" prop="info" />
        <el-table-column label="卖家" width="110" prop="seller" />
        <el-table-column label="到期" width="120" prop="expireAt" />
      </el-table>

      <div class="cards" v-loading="loading">
        <el-empty v-if="!loading && !items.length" description="暂无数据" />
        <el-card v-for="row in items" :key="row.id" class="item-card" shadow="never">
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
          :total="Math.min(total, pageSize * 100)"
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
