<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as jumpApi from '@/api/jump-integration'
import type { JumpDocs, JumpHost } from '@/api/jump-integration'

const loading = ref(false)
const docs = ref<JumpDocs | null>(null)
const baseUrl = ref('')
const remark = ref('')
const saving = ref(false)

async function load() {
  loading.value = true
  try {
    docs.value = await jumpApi.fetchJumpDocs()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '加载失败')
  } finally {
    loading.value = false
  }
}

async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(`${label}已复制`)
  } catch {
    ElMessage.error('复制失败，请手动选中')
  }
}

async function regenerate() {
  try {
    await ElMessageBox.confirm('更换密钥后，已部署的跳转页里的旧密钥会失效，需要重新部署。确定更换？', '更换密钥')
  } catch {
    return
  }
  try {
    docs.value = await jumpApi.regenerateJumpKey()
    ElMessage.success('密钥已更换')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '更换失败')
  }
}

async function addHost() {
  const url = baseUrl.value.trim()
  if (!url) {
    ElMessage.warning('请填写部署链接')
    return
  }
  saving.value = true
  try {
    const item = await jumpApi.addJumpHost({ baseUrl: url, remark: remark.value.trim() })
    baseUrl.value = ''
    remark.value = ''
    await load()
    ElMessage.success(item.usable ? '已入库，可用于域名池' : '已入库，当前未通过微信检测，暂不分配')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '入库失败')
  } finally {
    saving.value = false
  }
}

async function recheck(row: JumpHost) {
  try {
    const item = await jumpApi.recheckJumpHost(row.id)
    await load()
    ElMessage.success(item.usable ? '检测正常' : '检测完成，当前不可用')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '复检失败')
  }
}

async function toggle(row: JumpHost) {
  try {
    await jumpApi.setJumpHostStatus(row.id, row.status !== 'enabled')
    await load()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '更新失败')
  }
}

async function remove(row: JumpHost) {
  try {
    await ElMessageBox.confirm(`确定删除 ${row.baseUrl}？`, '删除部署链接')
  } catch {
    return
  }
  try {
    await jumpApi.removeJumpHost(row.id)
    await load()
    ElMessage.success('已删除')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '删除失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="page" v-loading="loading">
    <div class="head">
      <div>
        <h2>接入文档</h2>
        <p>
          把下面的 HTML 或 PHP 交给其他平台的 AI 部署成跳转页。入库未拦截的部署链接后，一级团队域名池里的对话链接会自动变成
          <code>部署域名/?url=原域名池链接</code>。
        </p>
      </div>
      <el-button @click="load">刷新</el-button>
    </div>

    <el-alert
      v-if="docs"
      :title="docs.note"
      type="info"
      :closable="false"
      show-icon
      class="note"
    />

    <el-card v-if="docs" shadow="never" class="card">
      <div class="card-head">
        <h3>接口与密钥</h3>
        <el-button size="small" @click="regenerate">更换密钥</el-button>
      </div>
      <p class="line"><span>接口地址</span><code>{{ docs.apiBase }}</code>
        <el-button size="small" type="primary" @click="copyText(docs.apiBase, '接口地址')">复制</el-button>
      </p>
      <p class="line"><span>密钥</span><code>{{ docs.apiKey }}</code>
        <el-button size="small" type="primary" @click="copyText(docs.apiKey, '密钥')">复制</el-button>
      </p>
      <p class="hint">请求示例：GET {{ docs.apiBase }}?key=密钥&url=https://dg5.zgn.app-fanya.com</p>
    </el-card>

    <el-card v-if="docs" shadow="never" class="card">
      <div class="card-head">
        <h3>HTML 代码（无注释）</h3>
        <el-button size="small" type="primary" @click="copyText(docs.html, 'HTML')">复制</el-button>
      </div>
      <pre>{{ docs.html }}</pre>
    </el-card>

    <el-card v-if="docs" shadow="never" class="card">
      <div class="card-head">
        <h3>PHP 代码（无注释）</h3>
        <el-button size="small" type="primary" @click="copyText(docs.php, 'PHP')">复制</el-button>
      </div>
      <pre>{{ docs.php }}</pre>
    </el-card>

    <el-card v-if="docs" shadow="never" class="card">
      <div class="card-head">
        <h3>给其他平台 AI 的部署文案</h3>
        <el-button size="small" type="primary" @click="copyText(docs.aiDeployText, '部署文案')">复制</el-button>
      </div>
      <pre>{{ docs.aiDeployText }}</pre>
    </el-card>

    <el-card shadow="never" class="card">
      <div class="card-head">
        <h3>部署链接入库</h3>
      </div>
      <p class="hint">填写 AI 部署好的根地址，例如 https://example.com 。系统会检测微信是否拦截；未拦截才会用来包装域名池链接。</p>
      <div class="form">
        <el-input v-model="baseUrl" placeholder="https://部署平台域名.com" clearable />
        <el-input v-model="remark" placeholder="备注（可选）" clearable />
        <el-button type="primary" :loading="saving" @click="addHost">入库</el-button>
      </div>

      <el-table :data="docs?.hosts || []" empty-text="还没有部署链接" style="width: 100%; margin-top: 16px">
        <el-table-column prop="baseUrl" label="部署链接" min-width="220" />
        <el-table-column prop="remark" label="备注" min-width="100" />
        <el-table-column label="微信" width="110">
          <template #default="{ row }">
            <el-tag :type="row.wechatState === 'safe' ? 'success' : row.wechatState === 'blocked' ? 'danger' : 'info'" size="small">
              {{ row.wechatStatus || row.wechatState || '未知' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            {{ row.status === 'enabled' ? '启用' : '停用' }}
          </template>
        </el-table-column>
        <el-table-column label="是否分配" width="100">
          <template #default="{ row }">
            {{ row.usable ? '是' : '否' }}
          </template>
        </el-table-column>
        <el-table-column label="操作" width="220" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="recheck(row)">复检</el-button>
            <el-button link @click="toggle(row)">{{ row.status === 'enabled' ? '停用' : '启用' }}</el-button>
            <el-button link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<style scoped>
.page { display: flex; flex-direction: column; gap: 16px; }
.head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.head h2 { margin: 0 0 6px; font-size: 20px; }
.head p { margin: 0; color: #667085; line-height: 1.6; max-width: 820px; }
.note { margin-bottom: 0; }
.card { border: 1px solid #e8edf2; }
.card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.card-head h3 { margin: 0; font-size: 16px; }
.line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 8px 0; }
.line span { color: #667085; min-width: 64px; }
.line code, pre, code { background: #f5f7fa; border-radius: 8px; }
.line code { padding: 6px 10px; word-break: break-all; }
pre { margin: 0; padding: 12px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: 12px; line-height: 1.55; }
.hint { color: #98a2b3; font-size: 13px; margin: 0 0 10px; }
.form { display: grid; grid-template-columns: 1.4fr 1fr auto; gap: 10px; }
@media (max-width: 800px) {
  .form { grid-template-columns: 1fr; }
}
</style>
