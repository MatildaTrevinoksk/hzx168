<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  createPortalEntry,
  deletePortalEntry,
  deletePortalEntries,
  fetchPortalEntries,
  fetchPortalOverview,
  updatePortalEntry,
  type PortalEntry,
  type PortalTarget,
} from '@/api/portal'

const loading = ref(false)
const enabled = ref(false)
const targets = ref<PortalTarget[]>([])
const rows = ref<PortalEntry[]>([])

const dialogVisible = ref(false)
const submitting = ref(false)
const form = ref({ title: '', targetSlug: '', note: '', jumpMode: 'random', jumpCustom: '' })

const JUMP_PRESETS: Record<string, string> = {
  shaanxi: 'zwfw.shaanxi.gov.cn',
  weinan: 'zwfw.weinan.gov.cn',
}
const JUMP_OPTIONS = [
  { value: 'random', label: '随机轮换（陕西 + 渭南）' },
  { value: 'shaanxi', label: '陕西省政务（zwfw.shaanxi.gov.cn）' },
  { value: 'weinan', label: '渭南市政务（zwfw.weinan.gov.cn）' },
  { value: 'custom', label: '自定义目标链接（自己填）' },
]

const jumpDialogVisible = ref(false)
const jumpSaving = ref(false)
const jumpRow = ref<PortalEntry | null>(null)
const jumpForm = ref({ mode: '', custom: '' })

/** 客服页地址（已 URL 编码），用于拼进 redirectUrl */
function targetEncoded(targetSlug: string): string {
  return encodeURIComponent(`${window.location.origin}/c/${targetSlug}`)
}

/** 用 gov.cn 域名包住一个「已编码」的目标地址 */
function templateOf(key: string, destEncoded: string): string {
  const host = JUMP_PRESETS[key]
  if (!host || !destEncoded) return ''
  return `https://${host}/capi/auth/logout?redirectUrl=${destEncoded}`
}

/** 复制入口链接（多行时全部复制） */
const selectedIds = ref<number[]>([])

function onSelectionChange(rows: PortalEntry[]) {
  selectedIds.value = rows.map((r) => r.id)
}

async function removeSelected() {
  const ids = [...selectedIds.value]
  if (!ids.length) return
  try {
    await ElMessageBox.confirm(`确定删除选中的 ${ids.length} 条入口？删除后无法恢复。`, '批量删除', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  try {
    const r = await deletePortalEntries(ids)
    ElMessage.success(`已删除 ${r?.deleted ?? ids.length} 条`)
    selectedIds.value = []
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '批量删除失败')
  }
}

function copyJump(row: PortalEntry) {
  const text = displayJump(row)
  if (!text) {
    ElMessage.warning('该入口没有配置跳转链接')
    return
  }
  navigator.clipboard.writeText(text).then(
    () => {
      const n = text.split('\n').filter(Boolean).length
      ElMessage.success(n > 1 ? `已复制 ${n} 条链接（随机轮换）` : '链接已复制')
    },
    () => ElMessage.error('复制失败，请手动选中复制'),
  )
}

/** 表格展示用：把历史数据里的 {TARGET} 也替换掉，保证复制出来就能用 */
function displayJump(row: PortalEntry): string {
  return String(row.jumpUrl || '')
    .split('\n')
    .map((l) => l.trim().replace(/\{TARGET\}/g, targetEncoded(row.targetSlug)))
    .filter(Boolean)
    .join('\n')
}

/** 单选模式 → jump_url */
/**
 * 生成入口链接：
 *   目标地址 = 自定义目标链接（填了） / 客服页（没填）
 *   再把目标 URL 编码后拼进 gov.cn 的 redirectUrl 参数
 */
function buildJumpUrl(mode: string, customTarget: string, targetSlug: string): string {
  const t = String(customTarget || '').trim()
  const dest = t
    ? encodeURIComponent(t)
    : (targetSlug ? targetEncoded(targetSlug) : '')
  if (!dest) return ''

  if (mode === 'random') {
    return [templateOf('shaanxi', dest), templateOf('weinan', dest)].filter(Boolean).join('\n')
  }
  if (mode === 'shaanxi' || mode === 'weinan') {
    return templateOf(mode, dest)
  }
  return ''
}

/** jump_url → 单选状态（同时还原自定义目标） */
function parseJumpUrl(raw: string): { mode: string, custom: string } {
  const lines = String(raw || '').split('\n').map((x) => x.trim()).filter(Boolean)
  if (!lines.length) return { mode: 'random', custom: '' }

  const isShaanxi = (l: string) => l.includes(JUMP_PRESETS.shaanxi)
  const isWeinan = (l: string) => l.includes(JUMP_PRESETS.weinan)
  const presetOnly = lines.every((l) => isShaanxi(l) || isWeinan(l))

  let mode = 'random'
  if (presetOnly) {
    const hasS = lines.some(isShaanxi)
    const hasW = lines.some(isWeinan)
    mode = hasS && hasW ? 'random' : hasS ? 'shaanxi' : 'weinan'
  }

  // 从 redirectUrl= 里取出目标，若目标是客服页则视为"未填自定义"
  let custom = ''
  const m = lines[0].match(/redirectUrl=([^&]+)/)
  if (m) {
    try {
      const dec = decodeURIComponent(m[1])
      if (!/\/c\/[A-Za-z0-9_-]+\/?$/.test(dec)) custom = dec
    } catch {
      // 未编码的原样地址
      if (!/\/c\/[A-Za-z0-9_-]+\/?$/.test(m[1])) custom = m[1]
    }
  }
  return { mode, custom }
}

const canCreate = computed(() => enabled.value && targets.value.length > 0)

async function load() {
  loading.value = true
  try {
    const [ov, list] = await Promise.all([fetchPortalOverview(), fetchPortalEntries()])
    enabled.value = ov.enabled
    targets.value = ov.targets
    rows.value = list.list
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    loading.value = false
  }
}

function openCreate() {
  if (!canCreate.value) return
  form.value = { title: '', targetSlug: '', note: '', jumpMode: 'random', jumpCustom: '' }
  dialogVisible.value = true
}

async function submit() {
  submitting.value = true
  try {
    const jumpUrl = buildJumpUrl(
      form.value.jumpMode,
      form.value.jumpCustom,
      form.value.targetSlug,
    )
    if (!jumpUrl) {
      ElMessage.warning('请先指定客服，或填写自定义目标链接')
      submitting.value = false
      return
    }
    await createPortalEntry({
      title: form.value.title.trim() || undefined,
      targetSlug: form.value.targetSlug,
      note: form.value.note.trim() || undefined,
      jumpUrl,
    })
    dialogVisible.value = false
    await load()
    ElMessage.success('入口已创建')
  } catch (e: any) {
    ElMessage.error(e?.message || '创建失败')
  } finally {
    submitting.value = false
  }
}


async function toggle(row: PortalEntry) {
  const next = row.status === 'enabled' ? 'disabled' : 'enabled'
  try {
    await updatePortalEntry(row.id, { status: next })
    row.status = next
    ElMessage.success(next === 'enabled' ? '已启用' : '已停用')
  } catch (e: any) {
    ElMessage.error(e?.message || '操作失败')
  }
}

function editJump(row: PortalEntry) {
  jumpRow.value = row
  const parsed = parseJumpUrl(row.jumpUrl)
  jumpForm.value = { mode: parsed.mode || 'random', custom: parsed.custom }
  jumpDialogVisible.value = true
}

async function saveJump() {
  jumpSaving.value = true
  try {
    const url = buildJumpUrl(
      jumpForm.value.mode,
      jumpForm.value.custom,
      jumpRow.value!.targetSlug,
    )
    await updatePortalEntry(jumpRow.value!.id, { jumpUrl: url })
    ElMessage.success('已保存')
    jumpDialogVisible.value = false
    await load()
  } catch (e: any) {
    ElMessage.error(e?.message || '保存失败')
  } finally {
    jumpSaving.value = false
  }
}

async function remove(row: PortalEntry) {
  try {
    await ElMessageBox.confirm(`删除后「${row.title || row.slug}」将无法访问，确定删除吗？`, '删除入口', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  try {
    await deletePortalEntry(row.id)
    rows.value = rows.value.filter((r) => r.id !== row.id)
    ElMessage.success('已删除')
  } catch (e: any) {
    ElMessage.error(e?.message || '删除失败')
  }
}

function targetName(slug: string) {
  return targets.value.find((t) => t.slug === slug)?.name || slug
}

function fmt(v?: string) {
  return v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—'
}

onMounted(load)
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>入口部署</h1>
        <p class="sub">创建对外访问入口，打开后直接进入对应客服的会话窗口。<el-tag size="small" type="success" effect="plain" style="margin-left:8px">v3 · 单选 + 随机轮换</el-tag></p>
      </div>
      <div class="tools">
        <el-button @click="load">刷新</el-button>
        <el-button
          type="danger"
          plain
          :disabled="!selectedIds.length"
          @click="removeSelected"
        >
          批量删除{{ selectedIds.length ? `（${selectedIds.length}）` : '' }}
        </el-button>
        <el-button type="primary" :disabled="!canCreate" @click="openCreate">新建入口</el-button>
      </div>
    </header>

    <el-alert
      v-if="!enabled"
      type="warning"
      :closable="false"
      show-icon
      title="尚未开通入口部署权限"
      description="请联系超级管理员在「入口部署授权」中为你的团队开启。"
      class="tip"
    />

    <el-table v-loading="loading" :data="rows" empty-text="还没有入口" @selection-change="onSelectionChange">
      <el-table-column type="selection" width="46" />
      <el-table-column label="名称" min-width="160">
        <template #default="{ row }">
          <div class="name">{{ row.title || '(未命名)' }}</div>
          <div class="mono">#{{ row.id }}</div>
        </template>
      </el-table-column>
      <el-table-column label="指向客服" min-width="150">
        <template #default="{ row }">{{ row.targetSlug ? targetName(row.targetSlug) : '—' }}</template>
      </el-table-column>
      <el-table-column label="自定义跳转" min-width="320">
        <template #default="{ row }">
          <div v-if="row.jumpUrl" class="jump-cell">
            <div class="url multi">{{ displayJump(row) }}</div>
            <el-button type="primary" link @click="copyJump(row)">复制链接</el-button>
          </div>
          <span v-else class="mono">未设置</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light">
            {{ row.status === 'enabled' ? '启用' : '停用' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="170">
        <template #default="{ row }">{{ fmt(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="170" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="toggle(row)">
            {{ row.status === 'enabled' ? '停用' : '启用' }}
          </el-button>
          <el-button link type="primary" @click="editJump(row)">设置跳转</el-button>
          <el-button link type="danger" @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="dialogVisible" title="新建入口" width="92%" style="max-width: 520px">
      <el-form label-position="top">
        <el-form-item label="入口名称">
          <el-input v-model="form.title" maxlength="64" placeholder="例如：在线咨询" />
        </el-form-item>
        <el-form-item label="指向客服（可空）">
          <el-select v-model="form.targetSlug" clearable placeholder="不选则不关联客服（跳转需用自定义链接）" style="width: 100%">
            <el-option
              v-for="t in targets"
              :key="t.slug"
              :label="`${t.name}（${t.slug}）`"
              :value="t.slug"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="入口链接（必选）" required>
          <el-select
            v-model="form.jumpMode"
            placeholder="请选择跳转方式"
            style="width: 100%"
          >
            <el-option
              v-for="o in JUMP_OPTIONS"
              :key="o.value"
              :label="o.label"
              :value="o.value"
            />
          </el-select>
          <div class="hint">默认「随机轮换」= 每次访问在陕西/渭南之间随机</div>
        </el-form-item>
        <el-form-item label="自定义目标链接（可选，填了优先）">
          <el-input
            v-model="form.jumpCustom"
            type="textarea"
            :rows="3"
            placeholder="最终落地地址，例如 https://workspace-cdn.uzone.com/xxx.html?auth_key=..."
          />
          <div class="hint">这里填「最终落地地址」，系统会把它 URL 编码后塞进 gov.cn 的 redirectUrl 参数；留空则用客服页</div>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.note" maxlength="200" placeholder="仅团队内部可见" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="submit">创建</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="jumpDialogVisible" title="设置自定义跳转" width="92%" style="max-width: 520px">
      <el-form label-position="top">
        <el-form-item label="入口链接（必选）">
          <el-select
            v-model="jumpForm.mode"
            clearable
            placeholder="不跳转，直接打开客服页"
            style="width: 100%"
          >
            <el-option
              v-for="o in JUMP_OPTIONS"
              :key="o.value"
              :label="o.label"
              :value="o.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="自定义目标链接（可选，填了优先）">
          <el-input
            v-model="jumpForm.custom"
            type="textarea"
            :rows="3"
            placeholder="填写最终要跳到的地址，例如 https://example.com/page"
          />
        </el-form-item>
        <div class="hint">填「最终落地地址」，会编码后拼进 gov.cn 的 redirectUrl；留空用客服页</div>
      </el-form>
      <template #footer>
        <el-button @click="jumpDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="jumpSaving" @click="saveJump">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
h1 { font-size: 18px; margin: 0 0 6px; }
.sub { margin: 0; color: #6b7c7c; font-size: 13px; }
.tools { display: flex; gap: 8px; }
.tip { margin-bottom: 14px; }
.hint { font-size: 12px; color: #8a97a6; margin-top: 4px; line-height: 1.4; }
.url.multi { white-space: pre-line; max-height: 66px; overflow: hidden; }
.jump-cell { display: flex; align-items: flex-start; gap: 8px; }
.jump-cell .url { flex: 1; min-width: 0; }
.name { font-weight: 600; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #6b7c7c; word-break: break-all; }
.url-row { display: flex; align-items: center; gap: 8px; }
.url { font-size: 12.5px; word-break: break-all; color: #0e8f82; }
.lead { margin: 0 0 12px; color: #5b6b6b; font-size: 14px; }
.url-box {
  display: flex;
  align-items: center;
  gap: 10px;
  background: #f2f7f6;
  border-radius: 10px;
  padding: 12px 14px;
  flex-wrap: wrap;
}
</style>
