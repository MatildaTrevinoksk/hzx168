<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage } from 'element-plus'
import { Lock, User } from '@element-plus/icons-vue'
import AuthShell from '@/components/AuthShell.vue'
import CsAvatar from '@/components/cs/CsAvatar.vue'
import { fetchOperatorEntry, operatorLogin, type OperatorEntry } from '@/api/hw'
import { useAgentSessionStore } from '@/stores/agentSession'
import { getOperatorCode, operatorChatsPath, setOperatorCode } from '@/utils/operatorMode'

const route = useRoute()
const router = useRouter()
const session = useAgentSessionStore()

const code = computed(() => String(route.params.code || ''))
const formRef = ref<FormInstance>()
const loading = ref(false)
const checking = ref(true)
const invalid = ref(false)
const entry = ref<OperatorEntry | null>(null)

const form = reactive({
  username: '',
  password: '',
})

const rules: FormRules = {
  username: [{ required: true, message: '请输入登录账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

async function checkCode() {
  checking.value = true
  invalid.value = false
  entry.value = null
  try {
    const result = await fetchOperatorEntry(code.value)
    if (!result.valid) {
      invalid.value = true
      return
    }
    entry.value = result
    if (session.isAgent && getOperatorCode() === code.value) {
      await router.replace(operatorChatsPath(code.value))
    }
  } catch {
    invalid.value = true
  } finally {
    checking.value = false
  }
}

async function onSubmit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  loading.value = true
  try {
    const payload = await operatorLogin(code.value, form.username, form.password)
    if (!payload?.token || !payload.agent) throw new Error('登录失败')
    session.applyAuth({ token: payload.token, agent: payload.agent })
    setOperatorCode(code.value)
    form.password = ''
    ElMessage.success('登录成功')
    await router.replace(operatorChatsPath(code.value))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '登录失败')
  } finally {
    loading.value = false
  }
}

onMounted(checkCode)
watch(code, checkCode)
</script>

<template>
  <AuthShell title="话务登录" :lead="entry?.name ? `${entry.name} 的话务页` : '使用客服账号进入话务会话'">
    <div v-if="checking" class="state">正在检查话务地址…</div>
    <div v-else-if="invalid" class="state error">话务地址无效或已失效，请联系团队获取新的地址。</div>
    <template v-else>
      <div v-if="entry?.avatar || entry?.avatarThumb" class="entry-avatar">
        <CsAvatar :size="56" :src="entry?.avatar" :thumb="entry?.avatarThumb" :name="entry?.name" />
      </div>
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        size="large"
        @submit.prevent="onSubmit"
      >
        <el-form-item label="登录账号" prop="username">
          <el-input v-model="form.username" placeholder="请输入登录账号" autocomplete="username">
            <template #prefix>
              <el-icon><User /></el-icon>
            </template>
          </el-input>
        </el-form-item>
        <el-form-item label="密码" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            placeholder="请输入密码"
            autocomplete="current-password"
            @keyup.enter="onSubmit"
          >
            <template #prefix>
              <el-icon><Lock /></el-icon>
            </template>
          </el-input>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" class="full" :loading="loading" @click="onSubmit">登录</el-button>
        </el-form-item>
      </el-form>
    </template>
  </AuthShell>
</template>

<style scoped>
.full {
  width: 100%;
}
.state {
  padding: 18px 0 6px;
  text-align: center;
  color: var(--el-text-color-secondary);
}
.state.error {
  color: var(--el-color-danger);
}
.entry-avatar {
  display: flex;
  justify-content: center;
  margin: 4px 0 16px;
}
</style>
