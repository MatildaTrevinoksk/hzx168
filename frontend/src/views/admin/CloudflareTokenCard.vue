<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as poolApi from '@/api/domain-pool'
import type { DomainPoolSettings } from '@/api/domain-pool'
import { copyText } from '@/utils/chat'

const emit = defineEmits<{
  (e: 'saved', settings: DomainPoolSettings): void
}>()

const settings = ref<DomainPoolSettings | null>(null)
const replacement = ref('')
const saving = ref(false)
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    settings.value = await poolApi.fetchSettings()
    emit('saved', settings.value)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '读取 Token 失败')
  } finally {
    loading.value = false
  }
}

async function copyToken() {
  const value = settings.value?.token || ''
  if (!value) {
    ElMessage.warning('还没有可复制的 Token')
    return
  }
  try {
    await copyText(value)
    ElMessage.success('Token 已复制')
  } catch {
    ElMessage.error('复制失败，请手动选中')
  }
}

async function replaceToken() {
  const value = replacement.value.trim()
  if (!value) {
    ElMessage.warning('请先填写新的 Cloudflare API Token')
    return
  }
  saving.value = true
  try {
    settings.value = await poolApi.saveSettings({ token: value })
    replacement.value = ''
    emit('saved', settings.value)
    ElMessage.success('Token 已替换')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    saving.value = false
  }
}

async function clearToken() {
  try {
    await ElMessageBox.confirm('清除后将无法拉取域名或改解析，已入库的域名仍保留。确定清除？', '清除 Token', {
      type: 'warning',
    })
  } catch {
    return
  }
  saving.value = true
  try {
    settings.value = await poolApi.saveSettings({ clearToken: true })
    replacement.value = ''
    emit('saved', settings.value)
    ElMessage.success('已清除 Token')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '清除失败')
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <el-card v-loading="loading" shadow="never" class="card">
    <h3>Cloudflare API Token</h3>
    <p class="muted">
      保存在服务器并加密。这里可以查看全文、复制，或换成新的 Token。域名池用的是同一份。
    </p>
    <p v-if="settings?.tokenUnreadable" class="warn">已保存的 Token 无法读取，请重新粘贴保存。</p>
    <p v-else-if="!settings?.token" class="muted">尚未保存 Token。</p>
    <div v-else class="form-row">
      <el-input :model-value="settings.token" readonly />
      <el-button type="primary" @click="copyToken">复制</el-button>
    </div>
    <div class="form-row">
      <el-input
        v-model="replacement"
        show-password
        clearable
        placeholder="粘贴新的 Token 以替换"
      />
      <el-button type="primary" :loading="saving" @click="replaceToken">
        {{ settings?.token ? '替换' : '保存' }}
      </el-button>
      <el-button :disabled="!settings?.tokenConfigured || saving" @click="clearToken">清除</el-button>
    </div>
  </el-card>
</template>

<style scoped>
.card {
  margin-bottom: 16px;
  border-radius: 16px;
  border: 1px solid var(--hz-line);
}

h3 {
  margin: 0 0 4px;
  font-size: 16px;
}

.muted,
.warn {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}

.muted {
  color: var(--hz-muted);
}

.warn {
  color: #b45309;
}

.form-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.form-row .el-input {
  max-width: 520px;
}

@media (max-width: 800px) {
  .form-row {
    flex-direction: column;
    align-items: stretch;
  }

  .form-row .el-input {
    max-width: none;
  }
}
</style>


