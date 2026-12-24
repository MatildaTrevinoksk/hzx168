<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import * as inviteApi from '@/api/invites'
import type { InviteCode } from '@/types'

const loading = ref(false)
const keyword = ref('')
const invites = ref<InviteCode[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(10)
const createVisible = ref(false)
const creating = ref(false)
const formRef = ref<FormInstance>()
const form = reactive({
  maxUses: 1,
  remark: '',
  expiresAt: '',
})

const formRules: FormRules = {
  maxUses: [{ required: true, message: '请填写可使用次数', trigger: 'change' }],
  remark: [{ max: 200, message: '备注不超过 200 个字', trigger: 'blur' }],
}

const displayList = () => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return invites.value
  return invites.value.filter((item) => {
    return (
      item.code.toLowerCase().includes(q) ||
      (item.remark || '').toLowerCase().includes(q)
    )
  })
}

const filtered = ref<InviteCode[]>([])

function applyFilter() {
  filtered.value = displayList()
}

async function load() {
  loading.value = true
  try {
    const result = await inviteApi.fetchInvites({
      page: page.value,
      pageSize: pageSize.value,
    })
    invites.value = result.list
    total.value = result.total
    applyFilter()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载邀请码失败')
  } finally {
    loading.value = false
  }
}

function formatTime(value?: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function statusLabel(row: InviteCode) {
  if (row.status === 'disabled') return '已停用'
  if (row.expiresAt && new Date(row.expiresAt) < new Date()) return '已过期'
  if (row.usedCount >= row.maxUses) return '已用完'
  return '可用'
}

function statusType(row: InviteCode) {
  return statusLabel(row) === '可用' ? 'success' : 'info'
}

async function copyCode(code: string) {
  try {
    await navigator.clipboard.writeText(code)
    ElMessage.success('邀请码已复制')
  } catch {
    ElMessage.error('复制失败，请手动复制')
  }
}

function openCreate() {
  form.maxUses = 1
  form.remark = ''
  form.expiresAt = ''
  createVisible.value = true
}

async function onCreate() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  creating.value = true
  try {
    const created = await inviteApi.createInvite({
      maxUses: form.maxUses,
      remark: form.remark,
      expiresAt: form.expiresAt || null,
    })
    ElMessage.success(`已创建邀请码 ${created.code}`)
    createVisible.value = false
    page.value = 1
    await load()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '生成失败')
  } finally {
    creating.value = false
  }
}

async function onToggle(row: InviteCode) {
  const enabled = row.status !== 'enabled'
  const action = enabled ? '启用' : '停用'
  try {
    await ElMessageBox.confirm(
      `确定${action}邀请码「${row.code}」吗？`,
      '确认操作',
      {
        type: 'warning',
        confirmButtonText: action,
        cancelButtonText: '取消',
      },
    )
    await inviteApi.updateInviteStatus(row.id, enabled)
    ElMessage.success(`已${action}`)
    await load()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : `${action}失败`)
  }
}

async function onDelete(row: InviteCode) {
  try {
    await ElMessageBox.confirm(
      '确定删除邀请码「' + row.code + '」吗？删除后该邀请码不能再用于注册，此操作不可恢复。',
      '删除邀请码',
      {
        type: 'warning',
        confirmButtonText: '确认删除',
        cancelButtonText: '取消',
      },
    )
    await inviteApi.deleteInvite(row.id)
    ElMessage.success('邀请码已删除')
    if (invites.value.length === 1 && page.value > 1) page.value -= 1
    await load()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '删除失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>邀请码管理</h2>
        <p>创建邀请码后发给用户，注册时必须填写</p>
      </div>
      <el-button type="primary" @click="openCreate">创建邀请码</el-button>
    </div>

    <el-card shadow="never" class="panel">
      <div class="toolbar">
        <div class="toolbar-left">
          <el-input
            v-model="keyword"
            placeholder="在本页搜索邀请码或备注"
            clearable
            class="search"
            @input="applyFilter"
            @clear="applyFilter"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
        </div>
        <el-button @click="load">刷新</el-button>
      </div>

      <el-table :data="filtered" v-loading="loading" empty-text="暂无邀请码" class="desktop-table">
        <el-table-column prop="code" label="邀请码" min-width="150" />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="statusType(row)" effect="light">{{ statusLabel(row) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="使用情况" width="110">
          <template #default="{ row }">{{ row.usedCount }} / {{ row.maxUses }}</template>
        </el-table-column>
        <el-table-column prop="remark" label="备注" min-width="140">
          <template #default="{ row }">{{ row.remark || '—' }}</template>
        </el-table-column>
        <el-table-column label="过期时间" min-width="180">
          <template #default="{ row }">{{ formatTime(row.expiresAt) }}</template>
        </el-table-column>
        <el-table-column label="创建时间" min-width="180">
          <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="200" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="copyCode(row.code)">复制</el-button>
            <el-button
              :type="row.status === 'enabled' ? 'warning' : 'success'"
              link
              @click="onToggle(row)"
            >
              {{ row.status === 'enabled' ? '停用' : '启用' }}
            </el-button>
            <el-button type="danger" link @click="onDelete(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards" v-loading="loading">
        <el-empty v-if="!loading && !filtered.length" description="暂无邀请码" />
        <el-card v-for="row in filtered" :key="row.id" class="invite-card" shadow="never">
          <div class="invite-top">
            <strong>{{ row.code }}</strong>
            <el-tag :type="statusType(row)" effect="light" size="small">
              {{ statusLabel(row) }}
            </el-tag>
          </div>
          <p>使用情况：{{ row.usedCount }} / {{ row.maxUses }}</p>
          <p>备注：{{ row.remark || '—' }}</p>
          <p>过期时间：{{ formatTime(row.expiresAt) }}</p>
          <p>创建时间：{{ formatTime(row.createdAt) }}</p>
          <div class="invite-actions">
            <el-button type="primary" plain @click="copyCode(row.code)">复制</el-button>
            <el-button
              :type="row.status === 'enabled' ? 'warning' : 'success'"
              @click="onToggle(row)"
            >
              {{ row.status === 'enabled' ? '停用' : '启用' }}
            </el-button>
            <el-button type="danger" plain @click="onDelete(row)">删除</el-button>
          </div>
        </el-card>
      </div>

      <div class="pager">
        <span class="pager-total">共 {{ total }} 条</span>
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          :page-sizes="[10, 20, 50]"
          layout="sizes, prev, pager, next"
          background
          @current-change="load"
          @size-change="() => { page = 1; load() }"
        />
      </div>
    </el-card>

    <el-dialog v-model="createVisible" title="创建邀请码" width="92%" style="max-width: 460px">
      <el-form ref="formRef" :model="form" :rules="formRules" label-position="top">
        <el-form-item label="可使用次数" prop="maxUses">
          <el-input-number v-model="form.maxUses" :min="1" :max="1000" />
        </el-form-item>
        <el-form-item label="过期时间" prop="expiresAt">
          <el-date-picker
            v-model="form.expiresAt"
            type="datetime"
            placeholder="可不填，表示长期有效"
            format="YYYY-MM-DD HH:mm"
            value-format="YYYY-MM-DDTHH:mm:ss"
            style="width: 100%"
          />
        </el-form-item>
        <el-form-item label="备注" prop="remark">
          <el-input v-model="form.remark" placeholder="可选，例如发给哪一批用户" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="creating" @click="onCreate">生成</el-button>
      </template>
    </el-dialog>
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
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 4px;
  font-size: 22px;
}

.head p,
.invite-card p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
}

.panel {
  border-radius: 16px;
  border: 1px solid var(--hz-line);
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.search {
  max-width: 320px;
  width: 100%;
}

.cards {
  display: none;
}

.invite-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}

.invite-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.invite-card p {
  margin: 4px 0;
}

.invite-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
}

.pager-total {
  color: var(--hz-muted);
  font-size: 14px;
  flex: none;
}

@media (max-width: 800px) {
  .desktop-table {
    display: none;
  }

  .cards {
    display: block;
  }

  .head {
    align-items: stretch;
    flex-direction: column;
  }

  .toolbar,
  .toolbar-left {
    flex-direction: column;
    align-items: stretch;
  }

  .search {
    max-width: none;
  }

  .pager {
    flex-wrap: wrap;
  }

  .pager :deep(.el-pagination) {
    flex-wrap: wrap;
    justify-content: flex-end;
  }
}
</style>
