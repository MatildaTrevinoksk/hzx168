<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'
import * as deployApi from '@/api/deploy'
import { useTeamStore } from '@/stores/team'
import { copyText } from '@/utils/chat'
import type { DeployLink, DeployTarget, HostedAccount, OwnerType } from '@/types'

const router = useRouter()
const team = useTeamStore()
const loading = ref(false)
const links = ref<DeployLink[]>([])
const platformFilter = ref('all')
const accounts = ref<HostedAccount[]>([])
const targets = ref<DeployTarget[]>([])
const createVisible = ref(false)
const creating = ref(false)
const createdLink = ref<DeployLink | null>(null)
const formRef = ref<FormInstance>()
const form = reactive({
  hostedAccountId: null as number | null,
  targetKey: '',
  title: '',
})
const formRules: FormRules = {
  title: [
    { required: true, message: '请填写名称', trigger: 'blur' },
    {
      validator: (_rule, value: string, callback) => {
        if (isPlaceholderName(value)) callback(new Error('请填写名称'))
        else callback()
      },
      trigger: 'blur',
    },
  ],
}

const usableAccounts = computed(() => accounts.value.filter((item) => item.usable))

/** 筛选按钮：全部 + 实际出现过的平台 */
const filterOptions = computed(() => {
  const map = new Map<string, string>()
  for (const item of links.value) {
    if (item.platform) map.set(item.platform, item.platformName || item.platform)
  }
  return [
    { code: 'all', name: '全部' },
    ...[...map.entries()].map(([code, name]) => ({ code, name })),
  ]
})

/** 按平台筛选后的列表 */
const filteredLinks = computed(() => {
  if (platformFilter.value === 'all') return links.value
  return links.value.filter((item) => item.platform === platformFilter.value)
})

function formatTime(value?: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

function targetKey(item: DeployTarget) {
  return `${item.ownerType}:${item.ownerId}`
}

function parseTargetKey(value: string): { ownerType: OwnerType; ownerId: number } | null {
  const index = value.indexOf(':')
  if (index <= 0) return null
  const ownerType = value.slice(0, index)
  const ownerId = Number(value.slice(index + 1))
  if ((ownerType !== 'team' && ownerType !== 'agent') || !Number.isInteger(ownerId)) return null
  return { ownerType, ownerId }
}

function targetLabel(item: DeployTarget) {
  const kind = item.ownerType === 'agent' ? '客服' : '团队'
  return `${item.ownerName}（${kind}）· ${item.chatUrl}`
}

function accountLabel(item: HostedAccount) {
  return `${item.platformName} · ${item.displayName || item.accountName || '托管账号'}`
}

function isPlaceholderName(value?: string | null) {
  const text = (value || '').trim()
  if (!text) return true
  const normalized = text.replace(/[\s（）()【】[\]\-_/]/g, '')
  return (
    normalized === '未命名' ||
    normalized === '未命名账号' ||
    normalized === '未命名链接' ||
    normalized === '未命名部署链接'
  )
}

function linkTitle(row: Pick<DeployLink, 'title' | 'platformName' | 'accountName' | 'ownerName' | 'chatUrl'>) {
  const title = (row.title || '').trim()
  if (!isPlaceholderName(title)) return title
  const parts = [row.platformName, row.accountName, row.ownerName || row.chatUrl].filter(
    (item) => !isPlaceholderName(item),
  )
  return parts.join(' · ') || '部署链接'
}

function statusLabel(row: DeployLink) {
  if (row.status === 'revoked') return '权限已收回'
  if (row.status === 'disabled') return '已关闭'
  if (!row.usable) return '不可用'
  return '已发布'
}

function statusType(row: DeployLink) {
  if (row.status === 'revoked') return 'danger'
  if (row.status === 'disabled') return 'warning'
  if (!row.usable) return 'warning'
  return 'success'
}

function statusReason(row: DeployLink) {
  if (row.status === 'revoked') return '超管已收回接口权限，该链接已不可用'
  if (row.status === 'published' && !row.usable) return '托管账号已关闭或不可用，该链接暂时无法访问'
  return ''
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

async function load() {
  loading.value = true
  try {
    const [linkList, accountList, targetList] = await Promise.all([
      deployApi.fetchDeployLinks(),
      deployApi.fetchHostedAccounts(),
      deployApi.fetchDeployTargets(),
    ])
    links.value = linkList
    accounts.value = accountList
    targets.value = targetList
    team.setDeployLinks(linkList)
    team.setHostedAccounts(accountList)
  } catch (error) {
    ElMessage.error(errorMessage(error, '加载部署链接失败'))
  } finally {
    loading.value = false
  }
}

function openCreate() {
  form.hostedAccountId = usableAccounts.value[0]?.id ?? null
  form.targetKey = targets.value[0] ? targetKey(targets.value[0]) : ''
  form.title = ''
  createdLink.value = null
  createVisible.value = true
  formRef.value?.clearValidate()
}

function closeCreate() {
  createVisible.value = false
  createdLink.value = null
}

async function submitCreate() {
  if (!usableAccounts.value.length) {
    ElMessage.warning('请先托管可用账号')
    return
  }
  if (form.hostedAccountId == null) {
    ElMessage.warning('请选择托管账号')
    return
  }
  const target = parseTargetKey(form.targetKey)
  if (!target) {
    ElMessage.warning('请选择要内嵌的客服对话链接')
    return
  }
  if (formRef.value) {
    const valid = await formRef.value.validate().catch(() => false)
    if (!valid) {
      ElMessage.warning('请填写名称')
      return
    }
  }
  const title = form.title.trim()
  if (isPlaceholderName(title)) {
    ElMessage.warning('请填写名称')
    return
  }
  creating.value = true
  try {
    const created = await deployApi.createDeployLink({
      hostedAccountId: form.hostedAccountId,
      ownerType: target.ownerType,
      ownerId: target.ownerId,
      title,
    })
    await load()
    createdLink.value = links.value.find((item) => item.id === created.id) || created
    ElMessage.success('已提交部署，稍后刷新列表查看部署链接')
  } catch (error) {
    ElMessage.error(errorMessage(error, '创建部署链接失败'))
  } finally {
    creating.value = false
  }
}

async function copyEmbedUrl(url: string, usable = true) {
  if (!url) {
    ElMessage.warning('部署链接还没生成，请稍后刷新列表')
    return
  }
  if (!usable) {
    ElMessage.warning('该链接已不可用，无法作为可用地址复制')
    return
  }
  try {
    await copyText(url)
    ElMessage.success('部署链接已复制')
  } catch {
    ElMessage.error('复制失败')
  }
}

async function copyLink(row: DeployLink) {
  await copyEmbedUrl(linkUrl(row), row.usable)
}

async function toggleLink(row: DeployLink) {
  if (row.status === 'revoked') return
  const publish = row.status !== 'published'
  const action = publish ? '启用' : '关闭'
  try {
    await ElMessageBox.confirm(
      publish
        ? `确定重新启用「${linkTitle(row)}」的部署链接吗？`
        : `关闭后，该地址将无法访问。确定关闭吗？`,
      `${action}部署链接`,
      { type: 'warning', confirmButtonText: action, cancelButtonText: '取消' },
    )
    const next = await deployApi.updateDeployLink(row.id, { status: publish ? 'published' : 'disabled' })
    links.value = links.value.map((item) => (item.id === next.id ? next : item))
    team.setDeployLinks(links.value)
    ElMessage.success(`已${action}`)
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(errorMessage(error, `${action}失败`))
  }
}

/** 各平台的实际部署地址 */
function linkUrl(row: DeployLink): string {
  return row.netlifyUrl || row.qwenShareUrl || row.embedUrl || ''
}

/** 该平台链接的叫法 */
function linkLabel(row: DeployLink): string {
  if (row.platform === 'netlify') return 'Netlify 链接'
  if (row.platform === 'qwen') return '千问链接'
  return '部署链接'
}

/** 绑定一个已存在的 Netlify 站点，之后「覆盖原站点」就覆盖它 */
async function bindSite(row: DeployLink) {
  try {
    const { value } = await ElMessageBox.prompt(
      '填 Netlify 站点地址或站点名，例如 https://e7hkda.netlify.app 或 e7hkda',
      '绑定已有站点',
      {
        inputPlaceholder: 'https://xxxx.netlify.app',
        confirmButtonText: '绑定',
        cancelButtonText: '取消',
      },
    )
    if (!value || !value.trim()) {
      ElMessage.warning('请填写站点地址或名称')
      return
    }
    await deployApi.bindNetlifySite(row.id, value.trim())
    ElMessage.success('已绑定站点')
    await load()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(errorMessage(error, '绑定失败'))
  }
}

/** 下拉菜单统一入口 */
function onDeployCommand(row: DeployLink, cmd: string) {
  if (cmd === 'bind') return bindSite(row)
  return republish(row, cmd as 'reuse' | 'new')
}

async function republish(row: DeployLink, mode: 'reuse' | 'new') {
  const tip =
    mode === 'new'
      ? '会新建一个 Netlify 站点（地址是新的，旧地址继续可用）'
      : '会覆盖原站点（地址不变，只更新页面内容）'
  try {
    await ElMessageBox.confirm(`确定重新部署「${linkTitle(row)}」？${tip}`, '重新部署', {
      type: 'warning',
      confirmButtonText: '开始部署',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  try {
    await deployApi.republishDeployLink(row.id, mode)
    ElMessage.success('已开始部署，几秒后刷新查看')
    await load()
  } catch (error) {
    ElMessage.error(errorMessage(error, '重新部署失败'))
  }
}

async function removeLink(row: DeployLink) {
  try {
    await ElMessageBox.confirm(
      `删除后无法恢复，确定删除「${linkTitle(row)}」的部署链接吗？`,
      '删除部署链接',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
    await deployApi.deleteDeployLink(row.id)
    links.value = links.value.filter((item) => item.id !== row.id)
    team.setDeployLinks(links.value)
    ElMessage.success('已删除')
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(errorMessage(error, '删除失败'))
  }
}

function goHostAccounts() {
  createVisible.value = false
  router.push('/home/hosted-accounts')
}

onMounted(load)
</script>

<template>
  <div class="page">
    <div class="head">
      <div>
        <h2>部署链接</h2>
        <p>选择已托管的账号和本团队的客服对话链接，生成可内嵌到千问、豆包中的访问地址。</p>
      </div>
      <el-button type="primary" @click="openCreate">新建部署链接</el-button>
    </div>

    <el-card v-loading="loading" shadow="never" class="panel">
      <div class="toolbar">
        <el-radio-group v-model="platformFilter" class="filters">
          <el-radio-button v-for="item in filterOptions" :key="item.code" :value="item.code">
            {{ item.name }}
          </el-radio-button>
        </el-radio-group>
        <span class="muted">
          共 {{ filteredLinks.length }} 条<template v-if="platformFilter !== 'all'"> / {{ links.length }}</template>
        </span>
        <el-button @click="load">刷新</el-button>
      </div>

      <el-table :data="filteredLinks" empty-text="暂无部署链接" class="desktop-table">
        <el-table-column label="名称" min-width="180">
          <template #default="{ row }">{{ linkTitle(row) }}</template>
        </el-table-column>
        <el-table-column label="平台" width="90">
          <template #default="{ row }">{{ row.platformName }}</template>
        </el-table-column>
        <el-table-column label="托管账号" min-width="140">
          <template #default="{ row }">{{ row.accountName || '—' }}</template>
        </el-table-column>
        <el-table-column label="对话入口" min-width="200">
          <template #default="{ row }">
            <div class="cell-main">{{ row.ownerName }}</div>
            <div class="url">{{ row.chatUrl }}</div>
          </template>
        </el-table-column>
        <el-table-column label="部署链接" min-width="260">
          <template #default="{ row }">
            <div class="link-cell">
              <span class="url">{{ linkUrl(row) }}</span>
              <el-button type="primary" link :disabled="!row.usable" @click="copyLink(row)">复制</el-button>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="150">
          <template #default="{ row }">
            <el-tag :type="statusType(row)" effect="light">{{ statusLabel(row) }}</el-tag>
            <div v-if="statusReason(row)" class="reason">{{ statusReason(row) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="270" fixed="right">
          <template #default="{ row }">
            <el-dropdown trigger="click" :teleported="true" @command="(cmd: string) => onDeployCommand(row, cmd)">
              <el-button type="primary" link>重新部署</el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="reuse">
                    覆盖原站点{{ row.netlifyUrl ? '（' + row.netlifyUrl.replace('https://', '') + '）' : '（还没绑定站点）' }}
                  </el-dropdown-item>
                  <el-dropdown-item command="new">新建站点（新地址）</el-dropdown-item>
                  <el-dropdown-item command="bind" divided>绑定已有站点…</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            <el-button
              v-if="row.status !== 'revoked'"
              :type="row.status === 'published' ? 'warning' : 'success'"
              link
              @click="toggleLink(row)"
            >
              {{ row.status === 'published' ? '关闭' : '启用' }}
            </el-button>
            <el-button type="danger" link @click="removeLink(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="cards">
        <el-empty v-if="!loading && !filteredLinks.length" description="暂无部署链接" />
        <el-card v-for="row in filteredLinks" :key="row.id" class="item-card" shadow="never">
          <div class="item-top">
            <strong>{{ linkTitle(row) }}</strong>
            <el-tag :type="statusType(row)" effect="light" size="small">{{ statusLabel(row) }}</el-tag>
          </div>
          <p>平台：{{ row.platformName }}</p>
          <p>托管账号：{{ row.accountName || '—' }}</p>
          <p>对话入口：{{ row.ownerName }}</p>
          <p class="url">{{ row.chatUrl }}</p>
          <p class="url">{{ linkLabel(row) }}：{{ linkUrl(row) }}</p>
          <p v-if="statusReason(row)" class="reason">{{ statusReason(row) }}</p>
          <p class="muted">更新时间：{{ formatTime(row.updatedAt || row.createdAt) }}</p>
          <div class="item-actions">
            <el-button type="primary" plain :disabled="!row.usable" @click="copyLink(row)">复制</el-button>
            <el-button @click="republish(row, 'reuse')">重新部署</el-button>
            <el-button v-if="row.status !== 'revoked'" @click="toggleLink(row)">
              {{ row.status === 'published' ? '关闭' : '启用' }}
            </el-button>
            <el-button type="danger" plain @click="removeLink(row)">删除</el-button>
          </div>
        </el-card>
      </div>
    </el-card>

    <el-dialog
      v-model="createVisible"
      :title="createdLink ? '部署成功' : '新建部署链接'"
      width="92%"
      style="max-width: 520px"
      @closed="createdLink = null"
    >
      <div v-if="createdLink" class="created-box">
        <p class="created-lead">已提交部署，Netlify 几秒完成、千问约 1-2 分钟。刷新列表即可在「部署链接」处复制地址。</p>
        <p class="created-name">{{ linkTitle(createdLink) }}</p>
        <div class="created-url">
          <span class="url">{{ linkUrl(createdLink) }}</span>
          <el-button type="primary" @click="copyEmbedUrl(linkUrl(createdLink), createdLink.usable)">复制部署链接</el-button>
        </div>
      </div>
      <template v-else>
        <el-alert
          v-if="!usableAccounts.length"
          type="warning"
          :closable="false"
          class="banner"
          title="还没有可用的托管账号。请先到「托管账号」扫码绑定，再来生成部署链接。"
        />
        <el-form v-else ref="formRef" :model="form" :rules="formRules" label-position="top">
          <el-form-item label="托管账号" required>
            <el-select v-model="form.hostedAccountId" placeholder="请选择可用的托管账号" style="width: 100%">
              <el-option v-for="item in usableAccounts" :key="item.id" :label="accountLabel(item)" :value="item.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="客服对话链接" required>
            <el-select v-model="form.targetKey" placeholder="请选择要内嵌的对话入口" style="width: 100%">
              <el-option v-for="item in targets" :key="targetKey(item)" :label="targetLabel(item)" :value="targetKey(item)" />
            </el-select>
          </el-form-item>
          <el-form-item label="名称" prop="title" required>
            <el-input v-model="form.title" maxlength="64" show-word-limit placeholder="请填写名称" />
          </el-form-item>
        </el-form>
      </template>
      <template #footer>
        <template v-if="createdLink">
          <el-button type="primary" @click="closeCreate">完成</el-button>
        </template>
        <template v-else>
          <el-button @click="closeCreate">取消</el-button>
          <el-button v-if="!usableAccounts.length" type="primary" @click="goHostAccounts">去托管账号</el-button>
          <el-button v-else type="primary" :loading="creating" @click="submitCreate">部署</el-button>
        </template>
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

h2 {
  margin: 0 0 4px;
  font-size: 22px;
}

.head p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 14px;
}

.muted,
.item-card p,
.reason,
.url,
.cell-main {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
  line-height: 1.6;
}

.cell-main {
  color: var(--hz-ink);
  font-size: 14px;
}

.panel {
  border: 1px solid var(--hz-line);
  border-radius: 16px;
}

.toolbar,
.item-top,
.item-actions,
.link-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.filters { margin-right: auto; }
.toolbar {
  justify-content: space-between;
  margin-bottom: 16px;
}

.link-cell {
  min-width: 0;
}

.url {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reason {
  margin-top: 4px;
  color: var(--el-color-danger);
  font-size: 12px;
  white-space: normal;
}

.banner {
  margin-bottom: 16px;
}

.cards {
  display: none;
}

.item-card {
  margin-bottom: 12px;
  border: 1px solid var(--hz-line);
}

.item-top {
  justify-content: space-between;
  margin-bottom: 8px;
}

.item-card p {
  margin: 4px 0;
}

.item-actions {
  flex-wrap: wrap;
  margin-top: 12px;
}

.created-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.created-lead,
.created-name {
  margin: 0;
  line-height: 1.6;
}

.created-lead {
  color: var(--hz-muted);
  font-size: 14px;
}

.created-name {
  font-weight: 650;
  color: var(--hz-ink);
}

.created-url {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--hz-line);
  border-radius: 12px;
  background: var(--hz-mint);
}

.created-url .url {
  flex: 1;
  white-space: normal;
  word-break: break-all;
  color: var(--hz-ink);
  font-size: 13px;
}

@media (max-width: 800px) {
  .page {
    padding: 16px 12px 24px;
  }

  .created-url {
    flex-direction: column;
    align-items: stretch;
  }

  .head,
  .toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .desktop-table {
    display: none;
  }

  .cards {
    display: block;
  }

  .url {
    white-space: normal;
    word-break: break-all;
  }
}
</style>
