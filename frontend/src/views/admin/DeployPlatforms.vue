<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import * as deployApi from '@/api/deploy'
import * as userApi from '@/api/users'
import type { AdminDeployPlatform, PublicUser } from '@/types'

const loadingPlatforms = ref(false)
const loadingUsers = ref(false)
const platforms = ref<AdminDeployPlatform[]>([])
const users = ref<PublicUser[]>([])
const keyword = ref('')
const grantSavingId = ref(0)

const filteredUsers = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return users.value
  return users.value.filter((item) => {
    return (
      item.username.toLowerCase().includes(q) ||
      (item.remark || '').toLowerCase().includes(q)
    )
  })
})

function platformCode(row: AdminDeployPlatform, index = 0) {
  const code = (row.code || '').trim()
  if (code) return code
  const name = `${row.name || ''}`.toLowerCase()
  if (name.includes('千问') || name.includes('qwen')) return 'qwen'
  if (name.includes('豆包') || name.includes('doubao')) return 'doubao'
  return `platform-${index}`
}

function hasGrant(user: PublicUser, code: string) {
  return (user.platformGrants || []).includes(code)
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

async function loadUsers() {
  loadingUsers.value = true
  try {
    const pageSize = 100
    let page = 1
    const list: PublicUser[] = []
    let total = 0
    do {
      const result = await userApi.fetchUsers({ page, pageSize })
      total = result.total
      list.push(...result.list)
      if (!result.list.length) break
      page += 1
    } while (list.length < total && page <= 50)
    users.value = list.filter((item) => item.role === 'user')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载团队列表失败')
  } finally {
    loadingUsers.value = false
  }
}

async function toggleGrant(user: PublicUser, code: string, enabled: string | number | boolean) {
  const on = Boolean(enabled)
  const current = user.platformGrants || []
  const already = current.includes(code)
  if (on === already) return
  const platformName = platforms.value.find((item, index) => platformCode(item, index) === code)?.name || code
  if (!on) {
    try {
      await ElMessageBox.confirm(
        `收回「${user.username}」的${platformName}接口权限后，这些账号已收回权限，已发布的部署链接也会立即失效。确定收回？`,
        '收回接口权限',
        { type: 'warning', confirmButtonText: '收回权限', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  const next = on ? [...current, code] : current.filter((item) => item !== code)
  grantSavingId.value = user.id
  try {
    const result = await deployApi.updateUserPlatformGrants(user.id, next)
    user.platformGrants = result.platforms
    ElMessage.success('授权已更新')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '更新授权失败')
  } finally {
    grantSavingId.value = 0
  }
}

onMounted(() => {
  loadPlatforms()
  loadUsers()
})
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>部署接口</h2>
        <p>查看可授权的部署接口，并按一级团队分别开关权限。团队通过官方 App 扫码托管账号。</p>
      </div>
    </div>

    <div class="platform-grid" v-loading="loadingPlatforms">
      <el-card v-for="(row, index) in platforms" :key="platformCode(row, index)" shadow="never" class="platform-card">
        <h3>{{ row.name }}</h3>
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

    <el-card shadow="never" class="panel">
      <div class="panel-head">
        <div>
          <h3>团队授权</h3>
          <p>为每个一级团队分别开关千问、豆包权限。收回后，已托管账号和已发布的部署链接会立即失效。</p>
        </div>
      </div>
      <div class="toolbar">
        <el-input
          v-model="keyword"
          placeholder="搜索用户名或备注"
          clearable
          class="search"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <el-button @click="loadUsers">刷新</el-button>
      </div>

      <el-table :data="filteredUsers" v-loading="loadingUsers" empty-text="暂无团队用户" class="desktop-table">
        <el-table-column prop="username" label="团队账号" min-width="140" />
        <el-table-column label="备注" min-width="160">
          <template #default="{ row }">{{ row.remark || '—' }}</template>
        </el-table-column>
        <el-table-column
          v-for="(item, index) in platforms"
          :key="platformCode(item, index)"
          :label="item.name"
          min-width="120"
        >
          <template #default="{ row }">
            <el-switch
              :model-value="hasGrant(row, platformCode(item, index))"
              :disabled="grantSavingId === row.id"
              @change="(value: string | number | boolean) => toggleGrant(row, platformCode(item, index), value)"
            />
          </template>
        </el-table-column>
      </el-table>

      <div class="cards" v-loading="loadingUsers">
        <el-empty v-if="!loadingUsers && !filteredUsers.length" description="暂无团队用户" />
        <el-card v-for="row in filteredUsers" :key="row.id" class="user-card" shadow="never">
          <div class="user-card-top">
            <strong>{{ row.username }}</strong>
            <span class="muted">{{ row.remark || '无备注' }}</span>
          </div>
          <div class="grant-row" v-for="(item, index) in platforms" :key="platformCode(item, index)">
            <span>{{ item.name }}</span>
            <el-switch
              :model-value="hasGrant(row, platformCode(item, index))"
              :disabled="grantSavingId === row.id"
              @change="(value: string | number | boolean) => toggleGrant(row, platformCode(item, index), value)"
            />
          </div>
        </el-card>
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.page {
  max-width: 1120px;
  width: 100%;
  margin: 0 auto;
}

.head {
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 4px;
  font-size: 22px;
}

h3 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 650;
}

.head p,
.panel-head p,
.muted {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
  line-height: 1.6;
}

.head p {
  font-size: 14px;
  max-width: 760px;
}

.platform-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
  min-height: 80px;
}

.platform-card,
.panel {
  border-radius: 16px;
  border: 1px solid var(--hz-line);
}

.platform-card h3 {
  margin: 0;
  font-size: 18px;
}

.toolbar,
.user-card-top,
.grant-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.panel-head {
  margin-bottom: 16px;
}

.toolbar {
  margin-bottom: 16px;
}

.search {
  max-width: 320px;
  width: 100%;
}

.cards {
  display: none;
}

.user-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}

.user-card-top {
  margin-bottom: 8px;
}

.grant-row {
  padding: 8px 0;
  border-top: 1px solid var(--hz-line);
}

@media (max-width: 800px) {
  .platform-grid {
    grid-template-columns: 1fr;
  }

  .desktop-table {
    display: none;
  }

  .cards {
    display: block;
  }

  .toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .search {
    max-width: none;
  }
}
.token-state { margin: 6px 0; font-size: 12px; color: #0e8f82; }
.token-row { display: flex; gap: 8px; align-items: center; }
.token-hint { margin: 6px 0 0; font-size: 11px; color: #8a97a6; line-height: 1.4; word-break: break-all; }
</style>
