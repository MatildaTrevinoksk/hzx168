<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { FormInstance, FormRules, UploadRequestOptions } from 'element-plus'
import * as teamApi from '@/api/team'
import CsAvatar from '@/components/cs/CsAvatar.vue'
import ServiceHoursCard from '@/components/cs/ServiceHoursCard.vue'
import SplashSettingsCard from '@/components/cs/SplashSettingsCard.vue'
import { usePresenceStore } from '@/stores/presence'
import { useTeamStore } from '@/stores/team'
import type { Agent, ServiceHoursFields, SplashFields } from '@/types'
import { canCreateSeat, copyText, formatDateTime, formatSeatQuota } from '@/utils/chat'

const team = useTeamStore()
const presence = usePresenceStore()
const loading = ref(false)
const createVisible = ref(false)
const createSaving = ref(false)
const editVisible = ref(false)
const editSaving = ref(false)
const resetVisible = ref(false)
const resetSaving = ref(false)
const createFormRef = ref<FormInstance>()
const editFormRef = ref<FormInstance>()
const resetFormRef = ref<FormInstance>()

const createForm = reactive({
  name: '',
  username: '',
  password: '',
})

const editForm = reactive({
  id: 0,
  name: '',
  csAvatar: '',
  welcomeAvatar: '',
  welcomeAvatarThumb: '',
})

const resetForm = reactive({
  id: 0,
  name: '',
  password: '',
})

const canCreate = computed(() => canCreateSeat(team.seatQuota, team.enabledAgentCount))

const createRules: FormRules = {
  name: [
    { required: true, message: '请输入客服昵称', trigger: 'blur' },
    { min: 1, max: 32, message: '客服昵称需为 1-32 字', trigger: 'blur' },
  ],
  username: [
    { required: true, message: '请输入登录账号', trigger: 'blur' },
    { pattern: /^[a-zA-Z0-9_]{3,32}$/, message: '登录账号需为 3-32 位字母、数字或下划线', trigger: 'blur' },
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, max: 64, message: '密码长度需为 6-64 位', trigger: 'blur' },
  ],
}

const editRules: FormRules = {
  name: [
    { required: true, message: '请输入客服昵称', trigger: 'blur' },
    { min: 1, max: 32, message: '客服昵称需为 1-32 字', trigger: 'blur' },
  ],
}

const resetRules: FormRules = {
  password: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 6, max: 64, message: '密码长度需为 6-64 位', trigger: 'blur' },
  ],
}

async function load() {
  loading.value = true
  try {
    if (!team.profile) await team.loadProfile()
    await team.loadAgents()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载客服失败')
  } finally {
    loading.value = false
  }
}

async function applySplashToAgents(payload: SplashFields) {
  const list = team.agents
  if (!list.length) return
  await Promise.all(list.map((row) => teamApi.updateAgent(row.id, payload)))
}

async function saveSplash(payload: SplashFields) {
  const next = await teamApi.updateProfile(payload)
  team.setProfile(next)
  try {
    await applySplashToAgents({
      splashEnabled: next.splashEnabled !== false,
      splashAvatar: next.splashAvatar || '',
      splashWatermark: next.splashWatermark || '',
    })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '已保存团队设置，但同步到客服失败')
  }
}

async function applyHoursToAgents(payload: ServiceHoursFields) {
  const list = team.agents
  if (!list.length) return
  await Promise.all(list.map((row) => teamApi.updateAgent(row.id, payload)))
}

async function saveHours(payload: ServiceHoursFields) {
  const next = await teamApi.updateProfile(payload)
  team.setProfile(next)
  try {
    await applyHoursToAgents({
      serviceStart: next.serviceStart || '09:00',
      serviceEnd: next.serviceEnd || '21:00',
    })
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '已保存团队服务时间，但同步到客服失败')
  }
}

async function uploadSplash(file: File) {
  const result = await teamApi.upload(file)
  return result.path || result.url
}

function openCreate() {
  createForm.name = ''
  createForm.username = ''
  createForm.password = ''
  createVisible.value = true
}

async function submitCreate() {
  const valid = await createFormRef.value?.validate().catch(() => false)
  if (!valid) return
  createSaving.value = true
  try {
    await teamApi.createAgent({
      name: createForm.name.trim(),
      username: createForm.username.trim(),
      password: createForm.password,
    })
    createForm.password = ''
    ElMessage.success('客服已创建')
    createVisible.value = false
    await load()
    const profile = team.profile
    if (profile) {
      const created = team.agents.find((row) => row.username === createForm.username.trim())
      if (created) {
        await teamApi.updateAgent(created.id, {
          splashEnabled: profile.splashEnabled !== false,
          splashAvatar: profile.splashAvatar || '',
          splashWatermark: profile.splashWatermark || '',
          serviceStart: profile.serviceStart || '09:00',
          serviceEnd: profile.serviceEnd || '21:00',
        })
        await load()
      }
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '创建失败')
  } finally {
    createSaving.value = false
  }
}

function openEdit(row: Agent) {
  editForm.id = row.id
  editForm.name = row.name
  editForm.csAvatar = row.csAvatar || ''
  editForm.welcomeAvatar = row.welcomeAvatar || ''
  editForm.welcomeAvatarThumb = row.welcomeAvatarThumb || ''
  editVisible.value = true
}

async function uploadAvatar(options: UploadRequestOptions) {
  try {
    const file = options.file as File
    if (file.size > 10 * 1024 * 1024) {
      ElMessage.warning('图片不能超过 10MB')
      return
    }
    const result = await teamApi.upload(file)
    editForm.csAvatar = result.path || result.url
    options.onSuccess(result)
    ElMessage.success('头像已上传，请保存')
  } catch (error) {
    const message = error instanceof Error ? error.message : '上传失败'
    ElMessage.error(message)
  }
}

async function uploadWelcomeAvatar(options: UploadRequestOptions) {
  try {
    const file = options.file as File
    if (file.size > 10 * 1024 * 1024) {
      ElMessage.warning('图片不能超过 10MB')
      return
    }
    const result = await teamApi.upload(file)
    editForm.welcomeAvatar = result.path || result.url
    editForm.welcomeAvatarThumb = ''
    options.onSuccess(result)
    ElMessage.success('对话卡片头像已上传，请保存')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '上传失败')
  }
}

async function submitEdit() {
  const valid = await editFormRef.value?.validate().catch(() => false)
  if (!valid) return
  editSaving.value = true
  try {
    await teamApi.updateAgent(editForm.id, { name: editForm.name.trim(), csAvatar: editForm.csAvatar.trim(), welcomeAvatar: editForm.welcomeAvatar.trim() })
    ElMessage.success('已更新')
    editVisible.value = false
    await load()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '更新失败')
  } finally {
    editSaving.value = false
  }
}

async function toggleStatus(row: Agent) {
  const enabled = row.status !== 'enabled'
  const action = enabled ? '启用' : '停用'
  try {
    await ElMessageBox.confirm(`确定要${action}客服「${row.name}」吗？`, '确认操作', {
      type: 'warning',
      confirmButtonText: action,
      cancelButtonText: '取消',
    })
    await teamApi.updateAgent(row.id, { enabled })
    ElMessage.success(`已${action}`)
    await load()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : `${action}失败`)
  }
}

async function removeAgent(row: Agent) {
  try {
    await ElMessageBox.confirm(
      `确定删除客服「${row.name}」吗？删除后该账号无法登录，对话链接将失效，历史会话仍会保留在工作台，并释放坐席名额。`,
      '删除客服',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    )
    await teamApi.deleteAgent(row.id)
    presence.removeAgent(row.id)
    ElMessage.success('客服已删除')
    await load()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(error instanceof Error ? error.message : '删除失败')
  }
}

function agentOnline(row: Agent) {
  return presence.isAgentLoggedIn(row.id, row.loggedIn)
}

function openReset(row: Agent) {
  resetForm.id = row.id
  resetForm.name = row.name
  resetForm.password = ''
  resetVisible.value = true
}

async function submitReset() {
  const valid = await resetFormRef.value?.validate().catch(() => false)
  if (!valid) return
  resetSaving.value = true
  try {
    await teamApi.resetAgentPassword(resetForm.id, resetForm.password)
    resetForm.password = ''
    ElMessage.success('密码已重置')
    resetVisible.value = false
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '重置失败')
  } finally {
    resetSaving.value = false
  }
}

function operatorLink(row: Agent): string {
  if (row.operatorUrl) return row.operatorUrl
  if (row.operatorCode) return `${window.location.origin}/hw/${encodeURIComponent(row.operatorCode)}`
  return ''
}

async function copyOperator(row: Agent) {
  const url = operatorLink(row)
  if (!url) return
  try {
    await copyText(url)
    ElMessage.success('链接已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

function loginRegion(row: Agent) {
  return [row.lastLoginProvince, row.lastLoginCity].filter((part) => part && part.trim()).join(' ')
}

function loginOrigin(row: Agent) {
  if (!row.lastLoginAt && !row.lastLoginIp) return '从未登录'
  const region = loginRegion(row)
  if (row.lastLoginIp && region) return `${row.lastLoginIp}（${region}）`
  return row.lastLoginIp || region || '从未登录'
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>客服管理</h2>
        <p>
          坐席额度 {{ formatSeatQuota(team.seatQuota) }}，已开通 {{ team.enabledAgentCount }} 个。可为每位客服设置对外头像。
        </p>
      </div>
      <el-button v-if="team.seatQuota !== -1" type="primary" :disabled="!canCreate" @click="openCreate">
        创建客服
      </el-button>
    </div>

    <ServiceHoursCard
      class="splash-settings"
      :service-start="team.profile?.serviceStart || '09:00'"
      :service-end="team.profile?.serviceEnd || '21:00'"
      :save="saveHours"
    />

    <SplashSettingsCard
      class="splash-settings"
      :splash-enabled="team.profile?.splashEnabled !== false"
      :splash-avatar="team.profile?.splashAvatar || ''"
      :splash-avatar-thumb="team.profile?.splashAvatarThumb || ''"
      :splash-watermark="team.profile?.splashWatermark || ''"
      :upload="uploadSplash"
      :save="saveSplash"
    />

    <el-card shadow="never" class="panel">
      <el-table :data="team.agents" v-loading="loading" empty-text="暂无客服" class="desktop-table">
        <el-table-column label="头像" width="88" align="center">
          <template #default="{ row }">
            <CsAvatar class="agent-avatar" :size="48" square :src="row.csAvatar" :thumb="row.csAvatarThumb" :name="row.name || row.username" />
          </template>
        </el-table-column>
        <el-table-column prop="name" label="客服昵称" min-width="120" />
        <el-table-column prop="username" label="登录账号" min-width="120" />
        <el-table-column label="最近登录" min-width="170">
          <template #default="{ row }">{{ row.lastLoginAt ? formatDateTime(row.lastLoginAt) : '从未登录' }}</template>
        </el-table-column>
        <el-table-column label="登录 IP / 来源" min-width="180">
          <template #default="{ row }">
            <div class="ip-cell">
              <template v-if="!row.lastLoginAt && !row.lastLoginIp">从未登录</template>
              <template v-else>
                <div class="ip-value">{{ row.lastLoginIp || '—' }}</div>
                <div v-if="loginRegion(row)" class="ip-region">{{ loginRegion(row) }}</div>
              </template>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light">
              {{ row.status === 'enabled' ? '已启用' : '已停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="在线" width="100">
          <template #default="{ row }">
            <span class="presence" :class="{ on: agentOnline(row) }">
              <i></i>{{ agentOnline(row) ? '在线' : '离线' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="话务页登录地址" min-width="240">
          <template #default="{ row }">
            <div v-if="operatorLink(row)" class="op-link">
              <span>{{ operatorLink(row) }}</span>
              <el-button type="primary" link @click="copyOperator(row)">复制</el-button>
            </div>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" min-width="180">
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="268" fixed="right">
          <template #default="{ row }">
            <el-button type="primary" link @click="openEdit(row)">编辑 / 头像</el-button>
            <el-button :type="row.status === 'enabled' ? 'warning' : 'success'" link @click="toggleStatus(row)">
              {{ row.status === 'enabled' ? '停用' : '启用' }}
            </el-button>
            <el-button type="primary" link @click="openReset(row)">重置密码</el-button>
            <el-button type="danger" link @click="removeAgent(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards" v-loading="loading">
        <el-empty v-if="!loading && !team.agents.length" description="暂无客服" />
        <el-card v-for="row in team.agents" :key="row.id" class="agent-card" shadow="never">
          <div class="card-top">
            <CsAvatar class="agent-avatar" :size="48" square :src="row.csAvatar" :thumb="row.csAvatarThumb" :name="row.name || row.username" />
            <strong>{{ row.name }}</strong>
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light" size="small">
              {{ row.status === 'enabled' ? '已启用' : '已停用' }}
            </el-tag>
            <span class="presence" :class="{ on: agentOnline(row) }">
              <i></i>{{ agentOnline(row) ? '在线' : '离线' }}
            </span>
          </div>
          <p>登录账号：{{ row.username }}</p>
          <p>最近登录：{{ row.lastLoginAt ? formatDateTime(row.lastLoginAt) : '从未登录' }}</p>
          <p>登录来源：{{ loginOrigin(row) }}</p>
          <p>创建时间：{{ formatDateTime(row.createdAt) }}</p>
          <p v-if="operatorLink(row)" class="op-link">
            话务页登录地址：<span>{{ operatorLink(row) }}</span>
            <el-button type="primary" link @click="copyOperator(row)">复制</el-button>
          </p>
          <p v-else>话务页登录地址：—</p>
          <div class="card-actions">
            <el-button type="primary" plain @click="openEdit(row)">编辑 / 头像</el-button>
            <el-button :type="row.status === 'enabled' ? 'warning' : 'success'" @click="toggleStatus(row)">
              {{ row.status === 'enabled' ? '停用' : '启用' }}
            </el-button>
            <el-button @click="openReset(row)">重置密码</el-button>
            <el-button type="danger" plain @click="removeAgent(row)">删除</el-button>
          </div>
        </el-card>
      </div>
    </el-card>

    <el-dialog v-model="createVisible" title="创建客服" width="92%" style="max-width: 460px">
      <el-form ref="createFormRef" :model="createForm" :rules="createRules" label-position="top">
        <el-form-item label="客服昵称" prop="name">
          <el-input v-model="createForm.name" maxlength="32" show-word-limit placeholder="1-32 个字" />
        </el-form-item>
        <el-form-item label="登录账号" prop="username">
          <el-input v-model="createForm.username" maxlength="32" placeholder="3-32 位字母、数字或下划线" />
        </el-form-item>
        <el-form-item label="登录密码" prop="password">
          <el-input v-model="createForm.password" type="password" show-password maxlength="64" placeholder="6-64 位" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="createSaving" @click="submitCreate">创建</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="editVisible" title="编辑客服" width="92%" style="max-width: 460px">
      <el-form ref="editFormRef" :model="editForm" :rules="editRules" label-position="top">
        <el-form-item label="对外头像">
          <div class="avatar-edit">
            <CsAvatar class="agent-avatar" :size="72" square :src="editForm.csAvatar" :name="editForm.name" />
            <div class="avatar-actions">
              <el-upload :show-file-list="false" accept="image/*" :http-request="uploadAvatar">
                <el-button type="primary" plain>上传头像</el-button>
              </el-upload>
              <el-button v-if="editForm.csAvatar" text @click="editForm.csAvatar = ''">清除</el-button>
              <p>头像会显示在客服管理和对外对话页，建议使用清晰的方形图片。</p>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="对话卡片头像">
          <div class="avatar-edit">
            <CsAvatar
              :size="56"
              :src="editForm.welcomeAvatar || editForm.csAvatar"
              :thumb="editForm.welcomeAvatar ? editForm.welcomeAvatarThumb : ''"
              :name="editForm.name"
            />
            <div class="avatar-actions">
              <el-upload :show-file-list="false" accept="image/*" :http-request="uploadWelcomeAvatar">
                <el-button type="primary" plain>上传头像</el-button>
              </el-upload>
              <el-button v-if="editForm.welcomeAvatar" text @click="editForm.welcomeAvatar = ''; editForm.welcomeAvatarThumb = ''">清除</el-button>
              <p>只显示在访客页「您正在与谁沟通」卡片上。未设置时使用对外头像。</p>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="客服昵称" prop="name">
          <el-input v-model="editForm.name" maxlength="32" show-word-limit />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="editSaving" @click="submitEdit">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="resetVisible" title="重置密码" width="92%" style="max-width: 460px">
      <el-form ref="resetFormRef" :model="resetForm" :rules="resetRules" label-position="top">
        <el-form-item label="客服">
          <el-input :model-value="resetForm.name" disabled />
        </el-form-item>
        <el-form-item label="新密码" prop="password">
          <el-input v-model="resetForm.password" type="password" show-password maxlength="64" placeholder="6-64 位" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="resetVisible = false">取消</el-button>
        <el-button type="primary" :loading="resetSaving" @click="submitReset">确认重置</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page {
  max-width: 1120px;
  width: 100%;
  margin: 0 auto;
  padding: 8px 8px 24px;
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.splash-settings {
  margin-bottom: 16px;
}

h2 {
  margin: 0 0 4px;
  font-size: 22px;
}

.head p,
.agent-card p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
}

.panel {
  border-radius: 16px;
  border: 1px solid var(--hz-line);
}

.cards {
  display: none;
}

.agent-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}

.ip-cell {
  max-width: 240px;
  line-height: 1.4;
}

.ip-value {
  word-break: break-all;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

.ip-region {
  margin-top: 2px;
  color: var(--hz-muted);
  font-size: 12px;
}

.op-link {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.op-link span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-avatar {
  flex: none;
  border-radius: 12px;
  background: #dceeea;
  color: var(--hz-primary-deep);
  font-weight: 600;
}

.avatar-edit {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.avatar-actions p {
  margin: 8px 0 0;
  color: var(--hz-muted);
  font-size: 12px;
  line-height: 1.5;
}

.card-top {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 12px;
  margin-bottom: 8px;
}

.card-top .el-tag {
  margin-left: auto;
}

.presence {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #8a9390;
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
}

.presence i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #c5cdca;
}

.presence.on {
  color: var(--hz-primary-deep);
}

.presence.on i {
  background: #19b26b;
}

.agent-card p {
  margin: 4px 0;
}

.card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

@media (max-width: 800px) {
  .page {
    padding: 16px 12px 24px;
  }

  .desktop-table {
    display: none;
  }

  .cards {
    display: block;
  }

  .head {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
