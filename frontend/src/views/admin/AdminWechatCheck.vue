
<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  downloadAdminWechatCheck,
  parseDomainText,
  runAdminWechatCheck,
  saveWechatCheckLocal,
  uploadAdminWechatCheckTxt,
  wechatKindLabel,
  wechatKindTagType,
  type WechatCheckItem,
  type WechatKind,
} from '@/api/wechat-check'

const text = ref('')
const checking = ref(false)
const progress = ref(0)
const fileInput = ref<HTMLInputElement | null>(null)
const lastFile = ref<File | null>(null)
const resultId = ref<string | number | null>(null)
const items = ref<WechatCheckItem[]>([])
const filter = ref<'all' | WechatKind>('all')
let tick: ReturnType<typeof setInterval> | null = null

const domains = computed(() => parseDomainText(text.value))
const visible = computed(() => {
  if (filter.value === 'all') return items.value
  return items.value.filter((it) => it.kind === filter.value)
})
const counts = computed(() => {
  const acc = { safe: 0, continue: 0, blocked: 0, fail: 0 }
  for (const it of items.value) {
    if (it.kind === 'continue') acc.continue += 1
    else if (it.kind === 'blocked') acc.blocked += 1
    else if (it.kind === 'safe') acc.safe += 1
    else acc.fail += 1
  }
  return acc
})

function startProgress() {
  stopProgress()
  progress.value = 8
  tick = setInterval(() => {
    if (progress.value < 90) progress.value += Math.max(1, Math.round((90 - progress.value) / 14))
  }, 700)
}

function stopProgress() {
  if (tick) {
    clearInterval(tick)
    tick = null
  }
}

function openFile() {
  fileInput.value?.click()
}

async function onFile(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const name = file.name.toLowerCase()
  if (!name.endsWith('.txt') && file.type && file.type !== 'text/plain') {
    ElMessage.warning('请上传 txt 文件')
    return
  }
  try {
    const raw = await file.text()
    const parsed = parseDomainText(raw)
    if (!parsed.length) return ElMessage.warning('这个文件里没有可用的域名')
    const existing = new Set(domains.value)
    const merged = [...domains.value]
    for (const d of parsed) {
      if (!existing.has(d)) merged.push(d)
    }
    text.value = merged.join('\n')
    lastFile.value = file
    ElMessage.success(`已读入 ${parsed.length} 个域名`)
  } catch {
    ElMessage.error('读取文件失败')
  }
}

async function run() {
  if (checking.value) return
  const list = domains.value
  if (!list.length) return ElMessage.warning('请先输入或上传要检测的域名，一行一个')
  checking.value = true
  resultId.value = null
  items.value = []
  filter.value = 'all'
  startProgress()
  try {
    const usedUpload = !!(lastFile.value && list.join('\n') === parseDomainText(await lastFile.value.text()).join('\n'))
    const r = usedUpload && lastFile.value
      ? await uploadAdminWechatCheckTxt(lastFile.value)
      : await runAdminWechatCheck({ text: text.value, domains: list })
    items.value = r.items
    resultId.value = r.id ?? null
    progress.value = 100
    const msg = (r.message || '').trim() || `检测完成：正常 ${r.safe}，继续访问 ${r.continue}，停止访问 ${r.blocked}`
    if (r.blocked > 0 || r.continue > 0) ElMessage.warning(msg)
    else ElMessage.success(msg)
  } catch (e: any) {
    progress.value = 0
    ElMessage.error(e?.message || '检测失败，请稍后重试')
  } finally {
    stopProgress()
    checking.value = false
  }
}

async function download(format: 'csv' | 'txt') {
  if (!items.value.length) return ElMessage.warning('请先完成检测')
  try {
    if (resultId.value != null) {
      await downloadAdminWechatCheck(resultId.value, format)
    } else {
      saveWechatCheckLocal(items.value, format)
    }
  } catch {
    saveWechatCheckLocal(items.value, format)
  }
}

async function writeClipboard(value: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      /* fall through to the textarea copy */
    }
  }
  try {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '0'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.focus()
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

async function copySafeDomains() {
  if (checking.value) return
  const lines = items.value.filter((it) => it.kind === 'safe' && it.domain).map((it) => it.domain)
  if (!lines.length) {
    ElMessage.info('没有正常域名可复制')
    return
  }
  const ok = await writeClipboard(lines.join('\n'))
  if (ok) ElMessage.success(`已复制 ${lines.length} 个正常域名`)
  else ElMessage.error('复制失败，请手动复制正常域名')
}

function clearAll() {
  if (checking.value) return
  text.value = ''
  lastFile.value = null
  items.value = []
  resultId.value = null
  progress.value = 0
  filter.value = 'all'
}
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>微信域名检测</h1>
        <p class="sub">一行一个域名，也可上传 txt。检测结果只分正常、继续访问、停止访问，不需要额外授权。</p>
      </div>
      <div class="tools">
        <el-button :disabled="checking" @click="openFile">上传 txt</el-button>
        <el-button :disabled="checking || !text" @click="clearAll">清空</el-button>
        <el-button type="primary" :loading="checking" @click="run">
          {{ checking ? '检测中' : '开始检测' }}
        </el-button>
        <el-button :disabled="!items.length" @click="download('csv')">下载 CSV</el-button>
        <el-button :disabled="!items.length" @click="download('txt')">下载 TXT</el-button>
        <el-button :disabled="checking || !items.length" @click="copySafeDomains">一键复制正常域名</el-button>
      </div>
    </header>

    <input ref="fileInput" type="file" accept=".txt,text/plain" class="hidden-input" @change="onFile" />

    <el-input
      v-model="text"
      type="textarea"
      :rows="10"
      :disabled="checking"
      placeholder="一行一个域名，例如：&#10;example.com&#10;www.example.com"
    />
    <p class="hint">已识别 {{ domains.length }} 个域名，并发最高 100</p>

    <div v-if="checking || progress" class="progress-wrap">
      <el-progress :percentage="progress" :indeterminate="checking && progress < 100" :stroke-width="10" />
      <p class="hint">{{ checking ? `正在检测 ${domains.length} 个域名…` : '检测完成' }}</p>
    </div>

    <div v-if="items.length" class="summary">
      <el-button size="small" :type="filter === 'all' ? 'primary' : ''" plain @click="filter = 'all'">
        全部 {{ items.length }}
      </el-button>
      <el-button size="small" :type="filter === 'safe' ? 'success' : ''" plain @click="filter = 'safe'">
        正常 {{ counts.safe }}
      </el-button>
      <el-button size="small" :type="filter === 'continue' ? 'warning' : ''" plain @click="filter = 'continue'">
        继续访问 {{ counts.continue }}
      </el-button>
      <el-button size="small" :type="filter === 'blocked' ? 'danger' : ''" plain @click="filter = 'blocked'">
        停止访问 {{ counts.blocked }}
      </el-button>
    </div>

    <el-table v-if="items.length" :data="visible" empty-text="没有匹配的结果">
      <el-table-column prop="domain" label="域名" min-width="220" />
      <el-table-column label="状态" width="130">
        <template #default="{ row }">
          <el-tag size="small" :type="wechatKindTagType(row.kind)">
            {{ wechatKindLabel(row.kind) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="原文案" min-width="280">
        <template #default="{ row }">
          <span>{{ row.status_text || row.description || '—' }}</span>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; flex-wrap: wrap; }
h1 { font-size: 18px; margin: 0 0 6px; }
.sub { margin: 0; color: #6b7c7c; font-size: 13px; }
.tools { display: flex; gap: 8px; flex-wrap: wrap; }
.hidden-input { display: none; }
.hint { margin: 8px 0 0; color: #6b7c7c; font-size: 13px; }
.progress-wrap { margin: 16px 0 8px; max-width: 640px; }
.summary { display: flex; gap: 8px; margin: 16px 0 10px; flex-wrap: wrap; }
</style>

