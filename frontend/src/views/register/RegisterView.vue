<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage } from 'element-plus'
import { Lock, User } from '@element-plus/icons-vue'
import AuthShell from '@/components/AuthShell.vue'
import { useSessionStore } from '@/stores/session'
import { fetchCaptchaConfig } from '@/api/auth'

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string
          action?: string
          theme?: 'light' | 'dark' | 'auto'
          callback?: (token: string) => void
          'expired-callback'?: () => void
          'error-callback'?: () => void
        },
      ) => string
      reset: (widgetId?: string) => void
      remove: (widgetId?: string) => void
    }
  }
}

const router = useRouter()
const session = useSessionStore()
const formRef = ref<FormInstance>()
const loading = ref(false)
const turnstileEl = ref<HTMLElement | null>(null)
const turnstileToken = ref('')
const captchaLoading = ref(true)
const captchaError = ref('')
let widgetId: string | undefined

const form = reactive({
  username: '',
  password: '',
  confirmPassword: '',
})

const rules: FormRules = {
  username: [
    { required: true, message: '请输入用户名', trigger: 'blur' },
    {
      pattern: /^[a-zA-Z0-9_]{3,32}$/,
      message: '用户名为 3 到 32 位字母、数字或下划线',
      trigger: 'blur',
    },
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, message: '密码至少 6 位', trigger: 'blur' },
  ],
  confirmPassword: [
    { required: true, message: '请再次输入密码', trigger: 'blur' },
    {
      validator: (_rule, value: string, callback) => {
        if (value !== form.password) callback(new Error('两次输入的密码不一致'))
        else callback()
      },
      trigger: 'blur',
    },
  ],
}

function loadTurnstileScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-cf-turnstile="1"]')
    if (existing) {
      if (window.turnstile) {
        resolve()
        return
      }
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error('Cloudflare 验证脚本加载失败')), { once: true })
      return
    }
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.defer = true
    script.dataset.cfTurnstile = '1'
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Cloudflare 验证脚本加载失败'))
    document.head.appendChild(script)
  })
}

async function initTurnstile() {
  captchaLoading.value = true
  captchaError.value = ''
  try {
    const cfg = await fetchCaptchaConfig()
    if (!cfg.siteKey) {
      captchaError.value = '人机验证未配置，请联系管理员'
      return
    }
    await loadTurnstileScript()
    await nextTick()
    if (!turnstileEl.value || !window.turnstile) {
      captchaError.value = '验证组件初始化失败，请刷新页面'
      return
    }
    widgetId = window.turnstile.render(turnstileEl.value, {
      sitekey: cfg.siteKey,
      action: 'register',
      theme: 'light',
      callback: (token: string) => {
        turnstileToken.value = token
        captchaError.value = ''
      },
      'expired-callback': () => {
        turnstileToken.value = ''
      },
      'error-callback': () => {
        turnstileToken.value = ''
        captchaError.value = '验证加载异常，请点击刷新重试'
      },
    })
  } catch (err) {
    captchaError.value = err instanceof Error ? err.message : '人机验证加载失败'
  } finally {
    captchaLoading.value = false
  }
}

function resetTurnstile() {
  turnstileToken.value = ''
  if (widgetId && window.turnstile) {
    try {
      window.turnstile.reset(widgetId)
    } catch {
      // ignore
    }
  }
}

onMounted(() => {
  void initTurnstile()
})

onBeforeUnmount(() => {
  if (widgetId && window.turnstile) {
    try {
      window.turnstile.remove(widgetId)
    } catch {
      // ignore
    }
  }
})

async function onSubmit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  if (!turnstileToken.value) {
    ElMessage.warning('请先完成 Cloudflare 人机验证')
    return
  }
  loading.value = true
  try {
    await session.register({
      username: form.username.trim(),
      password: form.password,
      turnstileToken: turnstileToken.value,
    })
    ElMessage.success('注册成功，已默认开通免费档（一级团队）')
    await nextTick()
    await router.replace('/home/plan')
  } catch (error) {
    resetTurnstile()
    ElMessage.error(error instanceof Error ? error.message : '注册失败')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <AuthShell title="开放注册" lead="无需邀请码，注册后默认为一级团队（免费档可免费使用微信域名检测）">
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      size="large"
      @submit.prevent="onSubmit"
    >
      <el-form-item label="用户名" prop="username">
        <el-input v-model="form.username" placeholder="3 到 32 位字母、数字或下划线" maxlength="32">
          <template #prefix>
            <el-icon><User /></el-icon>
          </template>
        </el-input>
      </el-form-item>
      <el-form-item label="密码" prop="password">
        <el-input v-model="form.password" type="password" show-password placeholder="至少 6 位">
          <template #prefix>
            <el-icon><Lock /></el-icon>
          </template>
        </el-input>
      </el-form-item>
      <el-form-item label="确认密码" prop="confirmPassword">
        <el-input
          v-model="form.confirmPassword"
          type="password"
          show-password
          placeholder="再次输入密码"
        >
          <template #prefix>
            <el-icon><Lock /></el-icon>
          </template>
        </el-input>
      </el-form-item>
      <el-form-item label="人机验证（Cloudflare）">
        <div class="turnstile-box">
          <div ref="turnstileEl" class="turnstile-widget" />
          <div v-if="captchaLoading" class="captcha-tip">正在加载 Cloudflare 验证...</div>
          <div v-if="captchaError" class="captcha-err">
            {{ captchaError }}
            <el-button type="primary" link size="small" @click="initTurnstile">重新加载</el-button>
          </div>
        </div>
      </el-form-item>
      <el-form-item>
        <el-button
          type="primary"
          class="full"
          :loading="loading"
          :disabled="!turnstileToken"
          @click="onSubmit"
        >
          立即注册
        </el-button>
      </el-form-item>
    </el-form>
    <p class="foot">
      已有账号？
      <el-button type="primary" link @click="router.push('/login')">去登录</el-button>
    </p>
  </AuthShell>
</template>

<style scoped>
.full {
  width: 100%;
  height: 44px;
  font-size: 16px;
}

.turnstile-box {
  width: 100%;
  min-height: 68px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.turnstile-widget {
  min-height: 65px;
}

.captcha-tip {
  font-size: 13px;
  color: var(--hz-muted);
}

.captcha-err {
  margin-top: 6px;
  font-size: 13px;
  color: #dc2626;
}

.foot {
  margin: 4px 0 0;
  text-align: center;
  color: var(--hz-muted);
  font-size: 14px;
}
</style>
