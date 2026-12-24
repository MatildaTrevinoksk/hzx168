<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import * as userApi from '@/api/users'
import type { PublicUser } from '@/types'
import { formatSeatQuota } from '@/utils/chat'

const loading = ref(false)
const keyword = ref('')
const users = ref<PublicUser[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(10)
const remarkVisible = ref(false)
const remarkSaving = ref(false)
const remarkFormRef = ref<FormInstance>()
const remarkForm = reactive({
  id: 0,
  username: '',
  remark: '',
})

const remarkRules: FormRules = {
  remark: [{ max: 200, message: '备注不超过 200 个字', trigger: 'blur' }],
}

const balanceVisible = ref(false)
const balanceSaving = ref(false)
const balanceForm = reactive({
  id: 0,
  username: '',
  current: 0,
  mode: 'add' as 'add' | 'sub' | 'set',
  amount: 0,
  remark: '',
})

function openBalance(user: PublicUser) {
  balanceForm.id = user.id
  balanceForm.username = user.username
  balanceForm.current = Number(user.balanceUsdt || 0)
  balanceForm.mode = 'add'
  balanceForm.amount = 0
  balanceForm.remark = ''
  balanceVisible.value = true
}

async function saveBalance() {
  if (!(balanceForm.amount > 0)) return ElMessage.warning('请输入金额')
  const cur = Number(balanceForm.current)
  let delta = 0
  if (balanceForm.mode === 'add') delta = balanceForm.amount
  else if (balanceForm.mode === 'sub') delta = -balanceForm.amount
  else delta = balanceForm.amount - cur

  if (delta === 0) return ElMessage.warning('金额没有变化')
  if (cur + delta < 0) return ElMessage.warning('扣减后余额会变成负数')

  balanceSaving.value = true
  try {
    const { data } = await (await import('@/api/http')).http.post(
      `/admin/wallet/balance/${balanceForm.id}/adjust`,
      { currency: 'USDT', amount: delta, remark: balanceForm.remark || '管理员调整' },
    )
    const r = (data && data.data) || {}
    ElMessage.success(`已调整，当前余额 ${Number(r.balance || 0).toFixed(2)} USDT`)
    balanceVisible.value = false
    await load()
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.message || e?.message || '调整失败')
  } finally {
    balanceSaving.value = false
  }
}

const quotaVisible = ref(false)
const quotaSaving = ref(false)
const quotaForm = reactive({
  id: 0,
  username: '',
  mode: 'limited' as 'none' | 'unlimited' | 'limited',
  amount: 1,
})

function quotaValue() {
  if (quotaForm.mode === 'none') return -1
  if (quotaForm.mode === 'unlimited') return 0
  return quotaForm.amount
}

function openQuota(user: PublicUser) {
  quotaForm.id = user.id
  quotaForm.username = user.username
  const value = user.seatQuota ?? -1
  if (value === -1) {
    quotaForm.mode = 'none'
    quotaForm.amount = 1
  } else if (value === 0) {
    quotaForm.mode = 'unlimited'
    quotaForm.amount = 1
  } else {
    quotaForm.mode = 'limited'
    quotaForm.amount = value
  }
  quotaVisible.value = true
}

async function saveQuota() {
  const seatQuota = quotaValue()
  if (!Number.isInteger(seatQuota) || seatQuota < -1 || seatQuota > 9999) {
    ElMessage.error('坐席数量需为 -1、0 或 1-9999 的整数')
    return
  }
  if (quotaForm.mode === 'limited' && quotaForm.amount < 1) {
    ElMessage.error('指定数量需为 1-9999')
    return
  }
  quotaSaving.value = true
  try {
    await userApi.updateSeatQuota(quotaForm.id, seatQuota)
    ElMessage.success('坐席数量已更新')
    quotaVisible.value = false
    await load()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '更新失败')
  } finally {
    quotaSaving.value = false
  }
}

async function load() {
  loading.value = true
  try {
    const result = await userApi.fetchUsers({
      keyword: keyword.value.trim(),
      page: page.value,
      pageSize: pageSize.value,
    })
    users.value = result.list
    total.value = result.total
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载用户失败')
  } finally {
    loading.value = false
  }
}

function formatTime(value?: string) {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function onSearch() {
  page.value = 1
  load()
}

async function toggleStatus(user: PublicUser) {
  const enabled = user.status !== 'enabled'
  const action = enabled ? '启用' : '停用'
  try {
    await ElMessageBox.confirm(`确定要${action}用户「${user.username}」吗？`, '确认操作', {
      type: 'warning',
      confirmButtonText: action,
      cancelButtonText: '取消',
    })
    await userApi.updateUserStatus(user.id, enabled)
    ElMessage.success(`已${action}`)
    await load()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : `${action}失败`)
  }
}

function openRemark(user: PublicUser) {
  remarkForm.id = user.id
  remarkForm.username = user.username
  remarkForm.remark = user.remark || ''
  remarkVisible.value = true
}

async function saveRemark() {
  const valid = await remarkFormRef.value?.validate().catch(() => false)
  if (!valid) return
  remarkSaving.value = true
  try {
    await userApi.updateUserRemark(remarkForm.id, remarkForm.remark)
    ElMessage.success('备注已保存')
    remarkVisible.value = false
    await load()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    remarkSaving.value = false
  }
}


async function removeUser(user: PublicUser) {
  try {
    await ElMessageBox.confirm(
      `确定要删除用户「${user.username}」吗？该用户的客服、会话和相关配置也会一并删除，此操作不可恢复。`,
      '删除用户',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' },
    )
    await userApi.deleteUser(user.id)
    ElMessage.success('用户已删除')
    await load()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '删除失败')
  }
}


// 「编辑」弹窗：集中放置原来的行操作和重置密码
const editVisible = ref(false)
const editId = ref(0)
const editUser = computed<PublicUser | null>(() => users.value.find((u) => u.id === editId.value) || null)

function openEdit(user: PublicUser) {
  editId.value = user.id
  editVisible.value = true
}

const pwdVisible = ref(false)
const pwdSaving = ref(false)
const pwdDone = ref('')
const pwdFormRef = ref<FormInstance>()
const pwdForm = reactive({
  id: 0,
  username: '',
  password: '',
  confirm: '',
})

const pwdRules: FormRules = {
  password: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 6, max: 64, message: '密码长度需为 6-64 位', trigger: 'blur' },
  ],
  confirm: [
    {
      validator: (_rule: unknown, value: string, callback: (e?: Error) => void) => {
        if (value !== pwdForm.password) callback(new Error('两次输入的密码不一致'))
        else callback()
      },
      trigger: 'blur',
    },
  ],
}

function genPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const arr = new Uint32Array(12)
  crypto.getRandomValues(arr)
  const pwd = Array.from(arr, (n) => chars[n % chars.length]).join('')
  pwdForm.password = pwd
  pwdForm.confirm = pwd
}

function openResetPassword(user: PublicUser) {
  pwdForm.id = user.id
  pwdForm.username = user.username
  pwdForm.password = ''
  pwdForm.confirm = ''
  pwdDone.value = ''
  pwdVisible.value = true
}

async function saveResetPassword() {
  const valid = await pwdFormRef.value?.validate().catch(() => false)
  if (!valid) return
  try {
    await ElMessageBox.confirm(
      '确定重置用户「' + pwdForm.username + '」的登录密码吗？重置后旧密码立即失效。',
      '重置密码',
      { type: 'warning', confirmButtonText: '确认重置', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  pwdSaving.value = true
  try {
    const result = await userApi.resetUserPassword(pwdForm.id, { password: pwdForm.password })
    pwdDone.value = result.password
    ElMessage.success('密码已重置')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '重置密码失败')
  } finally {
    pwdSaving.value = false
  }
}

async function copyNewPassword() {
  try {
    await navigator.clipboard.writeText(pwdDone.value)
    ElMessage.success('新密码已复制')
  } catch {
    ElMessage.error('复制失败，请手动复制')
  }
}

async function removeUserFromEdit(user: PublicUser) {
  await removeUser(user)
  if (!users.value.some((u) => u.id === user.id)) editVisible.value = false
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>用户管理</h2>
        <p>点击「编辑」可停用或启用账号、修改备注、设置坐席和余额、重置密码或删除用户</p>
      </div>
    </div>

    <el-card shadow="never" class="panel">
      <div class="toolbar">
        <div class="toolbar-left">
          <el-input
            v-model="keyword"
            placeholder="搜索用户名或备注"
            clearable
            class="search"
            @keyup.enter="onSearch"
            @clear="onSearch"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
          <el-button type="primary" @click="onSearch">搜索</el-button>
        </div>
        <el-button @click="load">刷新</el-button>
      </div>

      <el-table :data="users" v-loading="loading" empty-text="暂无用户" class="desktop-table">
        <el-table-column prop="username" label="用户名" min-width="120" />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light">
              {{ row.status === 'enabled' ? '已启用' : '已停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="套餐" width="130">
          <template #default="{ row }">
            <el-tag v-if="row.planActive === false" type="info" effect="light">免费档</el-tag>
            <el-tag v-else-if="row.planPermanent" type="success" effect="light">正常（永久）</el-tag>
            <el-tag v-else type="success" effect="light">2666U月付</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="坐席数量" width="120">
          <template #default="{ row }">{{ formatSeatQuota(row.seatQuota) }}</template>
        </el-table-column>
        <el-table-column prop="remark" label="备注" min-width="180">
          <template #default="{ row }">{{ row.remark || '—' }}</template>
        </el-table-column>
        <el-table-column label="注册时间" min-width="180">
          <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="openEdit(row)">编辑</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards" v-loading="loading">
        <el-empty v-if="!loading && !users.length" description="暂无用户" />
        <el-card v-for="row in users" :key="row.id" class="user-card" shadow="never">
          <div class="user-card-top">
            <strong>{{ row.username }}</strong>
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light" size="small">
              {{ row.status === 'enabled' ? '已启用' : '已停用' }}
            </el-tag>
          </div>
          <p>坐席数量：{{ formatSeatQuota(row.seatQuota) }}</p>
          <p>余额：{{ Number(row.balanceUsdt || 0).toFixed(2) }} USDT</p>
          <p>备注：{{ row.remark || '—' }}</p>
          <p>注册时间：{{ formatTime(row.createdAt) }}</p>
          <div class="user-card-actions">
            <el-button type="primary" plain @click="openEdit(row)">编辑</el-button>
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

    <el-dialog v-model="remarkVisible" title="编辑备注" width="92%" style="max-width: 460px">
      <el-form ref="remarkFormRef" :model="remarkForm" :rules="remarkRules" label-position="top">
        <el-form-item label="用户">
          <el-input :model-value="remarkForm.username" disabled />
        </el-form-item>
        <el-form-item label="备注" prop="remark">
          <el-input
            v-model="remarkForm.remark"
            type="textarea"
            :rows="3"
            maxlength="200"
            show-word-limit
            placeholder="可选，给这个用户写一点说明"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="remarkVisible = false">取消</el-button>
        <el-button type="primary" :loading="remarkSaving" @click="saveRemark">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="quotaVisible" title="设置坐席数量" width="92%" style="max-width: 460px">
      <el-form label-position="top">
        <el-form-item label="用户">
          <el-input :model-value="quotaForm.username" disabled />
        </el-form-item>
        <el-form-item label="坐席数量">
          <el-radio-group v-model="quotaForm.mode">
            <el-radio value="none">不可创建（-1）</el-radio>
            <el-radio value="unlimited">不限制（0）</el-radio>
            <el-radio value="limited">指定数量</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="quotaForm.mode === 'limited'" label="数量">
          <el-input-number v-model="quotaForm.amount" :min="1" :max="9999" :step="1" />
        </el-form-item>
        <p class="quota-hint">-1 为不可创建，0 为不限制，1-9999 为可开通的二级客服上限。</p>
      </el-form>
      <template #footer>
        <el-button @click="quotaVisible = false">取消</el-button>
        <el-button type="primary" :loading="quotaSaving" @click="saveQuota">保存</el-button>
      </template>
    </el-dialog>
    <el-dialog v-model="balanceVisible" title="调整余额" width="440px">
      <div class="bal-head">
        <span>用户</span>
        <strong>{{ balanceForm.username }}</strong>
        <span class="bal-cur">当前 {{ balanceForm.current.toFixed(2) }} USDT</span>
      </div>
      <el-radio-group v-model="balanceForm.mode" style="margin: 12px 0">
        <el-radio value="add">增加</el-radio>
        <el-radio value="sub">扣减</el-radio>
        <el-radio value="set">设为</el-radio>
      </el-radio-group>
      <el-form label-width="70px">
        <el-form-item :label="balanceForm.mode === 'set' ? '目标值' : '金额'">
          <el-input-number v-model="balanceForm.amount" :min="0" :precision="2" style="width: 100%" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="balanceForm.remark" placeholder="选填，会记入流水" />
        </el-form-item>
      </el-form>
      <p class="bal-preview">
        调整后余额：
        <strong>
          {{
            balanceForm.mode === 'add'
              ? (balanceForm.current + balanceForm.amount).toFixed(2)
              : balanceForm.mode === 'sub'
                ? (balanceForm.current - balanceForm.amount).toFixed(2)
                : balanceForm.amount.toFixed(2)
          }} USDT
        </strong>
      </p>
      <template #footer>
        <el-button @click="balanceVisible = false">取消</el-button>
        <el-button type="primary" :loading="balanceSaving" @click="saveBalance">确认调整</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="editVisible" title="编辑用户" width="92%" style="max-width: 460px">
      <template v-if="editUser">
        <div class="edit-head">
          <strong>{{ editUser.username }}</strong>
          <el-tag :type="editUser.status === 'enabled' ? 'success' : 'info'" effect="light" size="small">
            {{ editUser.status === 'enabled' ? '已启用' : '已停用' }}
          </el-tag>
        </div>
        <p class="edit-meta">
          坐席数量：{{ formatSeatQuota(editUser.seatQuota) }} · 余额：{{ Number(editUser.balanceUsdt || 0).toFixed(2) }} USDT
        </p>
        <p class="edit-meta">备注：{{ editUser.remark || '—' }}</p>
        <div class="edit-actions">
          <el-button
            :type="editUser.status === 'enabled' ? 'warning' : 'success'"
            plain
            @click="toggleStatus(editUser)"
          >
            {{ editUser.status === 'enabled' ? '停用' : '启用' }}
          </el-button>
          <el-button type="primary" plain @click="openRemark(editUser)">备注</el-button>
          <el-button plain @click="openQuota(editUser)">坐席</el-button>
          <el-button type="success" plain @click="openBalance(editUser)">余额</el-button>
          <el-button type="warning" plain @click="openResetPassword(editUser)">重置密码</el-button>
          <el-button type="danger" plain @click="removeUserFromEdit(editUser)">删除</el-button>
        </div>
      </template>
      <template #footer>
        <el-button @click="editVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="pwdVisible" title="重置密码" width="92%" style="max-width: 460px">
      <template v-if="!pwdDone">
        <el-form ref="pwdFormRef" :model="pwdForm" :rules="pwdRules" label-position="top">
          <el-form-item label="用户">
            <el-input :model-value="pwdForm.username" disabled />
          </el-form-item>
          <el-form-item label="新密码" prop="password">
            <el-input v-model="pwdForm.password" placeholder="6-64 位，或点右侧随机生成" maxlength="64" autocomplete="new-password">
              <template #append>
                <el-button @click="genPassword">随机生成</el-button>
              </template>
            </el-input>
          </el-form-item>
          <el-form-item label="确认新密码" prop="confirm">
            <el-input v-model="pwdForm.confirm" maxlength="64" autocomplete="new-password" />
          </el-form-item>
        </el-form>
        <p class="quota-hint">重置后该用户需要用新密码登录，旧密码立即失效。</p>
      </template>
      <template v-else>
        <p>用户「{{ pwdForm.username }}」的密码已重置为：</p>
        <div class="pwd-done">
          <code>{{ pwdDone }}</code>
          <el-button type="primary" link @click="copyNewPassword">复制</el-button>
        </div>
        <p class="quota-hint">请把新密码告知该用户。关闭后将无法再次查看。</p>
      </template>
      <template #footer>
        <template v-if="!pwdDone">
          <el-button @click="pwdVisible = false">取消</el-button>
          <el-button type="primary" :loading="pwdSaving" @click="saveResetPassword">确认重置</el-button>
        </template>
        <el-button v-else type="primary" @click="pwdVisible = false">完成</el-button>
      </template>
    </el-dialog>

  </div>
</template>

<style scoped>
.edit-head { display: flex; align-items: center; gap: 8px; font-size: 16px; }
.edit-meta { margin: 6px 0 0; color: var(--hz-muted); font-size: 13px; }
.edit-actions { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 16px; }
.edit-actions .el-button { margin-left: 0; }
.pwd-done { display: flex; align-items: center; gap: 12px; margin: 8px 0; }
.pwd-done code { font-size: 18px; letter-spacing: 1px; padding: 4px 10px; background: #f4f6f8; border-radius: 6px; }

.bal-head { display: flex; align-items: center; gap: 8px; font-size: 13px; color: #6b7c7c; }
.bal-head strong { color: #1f2d3d; }
.bal-cur { margin-left: auto; color: #2aa76a; font-weight: 600; }
.bal-preview { margin: 8px 0 0; font-size: 13px; color: #6b7c7c; }
.bal-preview strong { color: #e2483d; font-size: 15px; }
.bal-ok { color: #2aa76a; font-weight: 600; }
.bal-zero { color: #b8c2cc; }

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
.user-card p {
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

.user-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}

.user-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.user-card p {
  margin: 4px 0;
}

.user-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.quota-hint {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
  line-height: 1.6;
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
