<script setup lang="ts">
import { nextTick, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage } from 'element-plus'
import { Lock, User } from '@element-plus/icons-vue'
import AuthShell from '@/components/AuthShell.vue'
import * as authApi from '@/api/auth'
import { useAgentSessionStore } from '@/stores/agentSession'
import { clearOperatorCode } from '@/utils/operatorMode'
import { useSessionStore } from '@/stores/session'

const router = useRouter()
const session = useSessionStore()
const agentSession = useAgentSessionStore()
const formRef = ref<FormInstance>()
const loading = ref(false)
const form = reactive({
  username: '',
  password: '',
})

const rules: FormRules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
}

async function onSubmit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  loading.value = true
  try {
    const payload = await authApi.login(form.username, form.password)
    if (payload.role === 'agent' || payload.agent) {
      if (!payload.agent) throw new Error('登录失败')
      session.clear()
      clearOperatorCode()
      agentSession.applyAuth({ token: payload.token, agent: payload.agent })
      form.password = ''
      ElMessage.success('登录成功')
      await nextTick()
      await router.replace('/agent/chats')
      return
    }
    if (!payload.user) throw new Error('登录失败')
    if (payload.user.role !== 'user') throw new Error('请从超级管理员入口登录')
    agentSession.clear()
    session.applyAuth({ token: payload.token, user: payload.user })
    ElMessage.success('登录成功')
    await nextTick()
    await router.replace('/home/chats')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '登录失败')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <AuthShell title="用户登录" lead="使用已注册的账号进入air管理系统">
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      size="large"
      @submit.prevent="onSubmit"
    >
      <el-form-item label="用户名" prop="username">
        <el-input v-model="form.username" placeholder="请输入用户名">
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
    <p class="foot">
      还没有账号？
      <el-button type="primary" link @click="router.push('/register')">去注册</el-button>
    </p>
  </AuthShell>
</template>

<style scoped>
.full {
  width: 100%;
  height: 44px;
  font-size: 16px;
}

.foot {
  margin: 4px 0 0;
  text-align: center;
  color: var(--hz-muted);
  font-size: 14px;
}
</style>
