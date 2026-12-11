<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as deployApi from '@/api/deploy'
import type { AdminDeployPlatform } from '@/types'

const loadingPlatforms = ref(false)
const platforms = ref<AdminDeployPlatform[]>([])

function platformCode(row: AdminDeployPlatform, index = 0) {
  const code = (row.code || '').trim()
  if (code) return code
  return `platform-${index}`
}

const netlifyToken = ref('')
const savingNetlify = ref(false)

async function saveNetlifyToken() {
  const t = netlifyToken.value.trim()
  if (!t) {
    ElMessage.warning('请先填写 Netlify Token')
    return
  }
  savingNetlify.value = true
  try {
    await deployApi.updateAdminPlatform('netlify', { appSecret: t })
    netlifyToken.value = ''
    await loadPlatforms()
    ElMessage.success('Netlify Token 已保存')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    savingNetlify.value = false
  }
}

async function copyToken(row: AdminDeployPlatform) {
  const token = (row.appSecret || '').trim()
  if (!token) {
    ElMessage.warning('还没有配置 Token')
    return
  }
  try {
    await navigator.clipboard.writeText(token)
    ElMessage.success('Token 已复制')
  } catch {
    ElMessage.error('复制失败，请手动选中')
  }
}

async function loadPlatforms() {
  loadingPlatforms.value = true
  try {
    platforms.value = await deployApi.fetchAdminPlatforms()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载部署接口失败')
  } finally {
    loadingPlatforms.value = false
  }
}

onMounted(() => {
  loadPlatforms()
})
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>部署接口</h2>
        <p>这里只展示部署接口本身的配置。已启用的接口对所有一级团队默认开放，不需要再按团队授权。</p>
      </div>
      <el-button @click="loadPlatforms">刷新</el-button>
    </div>

    <div class="platform-grid" v-loading="loadingPlatforms">
      <el-card v-for="(row, index) in platforms" :key="platformCode(row, index)" shadow="never" class="platform-card">
        <div class="platform-top">
          <h3>{{ row.name }}</h3>
          <el-tag :type="row.status === 'disabled' ? 'info' : 'success'" effect="light" size="small">
            {{ row.status === 'disabled' ? '已停用' : '已启用' }}
          </el-tag>
        </div>
        <p class="code">接口标识：{{ platformCode(row, index) }}</p>
        <template v-if="platformCode(row, index) === 'netlify'">
          <p class="token-state">
            {{ row.hasSecret ? '当前 Token（点击复制）' : '尚未配置 Token' }}
          </p>
          <div v-if="row.hasSecret" class="token-row">
            <el-input :model-value="row.appSecret" readonly />
            <el-button type="primary" size="small" @click="copyToken(row)">复制</el-button>
          </div>
          <el-input
            v-model="netlifyToken"
            placeholder="粘贴新的 Netlify Token 覆盖"
            show-password
            clearable
            style="margin-top: 8px"
          />
          <el-button
            type="primary"
            size="small"
            :loading="savingNetlify"
            style="margin-top: 8px"
            @click="saveNetlifyToken"
          >
            保存 Token
          </el-button>
          <p class="token-hint">
            app.netlify.com → User settings → Applications → Personal access tokens → New access token
          </p>
        </template>
      </el-card>
    </div>
    <el-empty v-if="!loadingPlatforms && !platforms.length" description="暂无部署接口" />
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
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 4px;
  font-size: 22px;
}

h3 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
}

.head p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
  line-height: 1.6;
  max-width: 760px;
}

.platform-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
  min-height: 80px;
}

.platform-card {
  border-radius: 16px;
  border: 1px solid var(--hz-line);
}

.platform-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.code {
  margin: 8px 0 0;
  color: var(--hz-muted);
  font-size: 13px;
}

@media (max-width: 800px) {
  .platform-grid {
    grid-template-columns: 1fr;
  }

  .head {
    flex-direction: column;
  }
}
.token-state { margin: 6px 0; font-size: 12px; color: #0e8f82; }
.token-row { display: flex; gap: 8px; align-items: center; }
.token-hint { margin: 6px 0 0; font-size: 11px; color: #8a97a6; line-height: 1.4; word-break: break-all; }
</style>

