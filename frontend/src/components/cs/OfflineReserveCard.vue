<script setup lang="ts">
import { reactive, ref } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import type { ReservedContact } from '@/api/cs'
import { formatDateTime } from '@/utils/chat'

defineProps<{
  reserved?: ReservedContact | null
  saving?: boolean
}>()

const emit = defineEmits<{
  submit: [payload: { name: string; phone: string }]
}>()

const formRef = ref<FormInstance>()
const form = reactive({
  name: '',
  phone: '',
})

const rules: FormRules = {
  name: [
    { required: true, message: '请填写姓名', trigger: 'blur' },
    { min: 2, max: 20, message: '姓名需为 2–20 个字', trigger: 'blur' },
  ],
  phone: [
    { required: true, message: '请填写手机号', trigger: 'blur' },
    { pattern: /^1[3-9]\d{9}$/, message: '请填写 11 位大陆手机号', trigger: 'blur' },
  ],
}

async function onSubmit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  emit('submit', { name: form.name.trim(), phone: form.phone.trim() })
}
</script>

<template>
  <div class="reserve">
    <template v-if="reserved">
      <p class="ok">您已预留成功，客服上班后会尽快联系您。</p>
      <dl>
        <div>
          <dt>姓名</dt>
          <dd>{{ reserved.name || '—' }}</dd>
        </div>
        <div>
          <dt>手机号</dt>
          <dd>{{ reserved.phone || '—' }}</dd>
        </div>
        <div>
          <dt>预留时间</dt>
          <dd>{{ formatDateTime(reserved.reservedAt) }}</dd>
        </div>
      </dl>
    </template>
    <el-form v-else ref="formRef" :model="form" :rules="rules" label-position="top" @submit.prevent="onSubmit">
      <p class="hint">您可以先留下姓名和手机号，客服上班后会尽快联系您。</p>
      <el-form-item label="姓名" prop="name">
        <el-input v-model="form.name" maxlength="20" show-word-limit placeholder="请填写姓名" />
      </el-form-item>
      <el-form-item label="手机号" prop="phone">
        <el-input v-model="form.phone" maxlength="11" inputmode="numeric" placeholder="请填写 11 位手机号" />
      </el-form-item>
      <el-button class="hit" type="primary" native-type="submit" :loading="saving">提交预留</el-button>
    </el-form>
  </div>
</template>

<style scoped>
.reserve {
  width: 100%;
  max-width: 360px;
  margin: 20px auto 0;
  text-align: left;
}

.hint,
.ok {
  margin: 0 0 14px;
  color: var(--hz-muted);
  font-size: 14px;
  line-height: 1.6;
}

.ok {
  color: var(--hz-primary-deep, #0b6e64);
}

dl {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 12px;
  background: #f5faf8;
}

dl div {
  display: flex;
  gap: 12px;
  align-items: baseline;
}

dt {
  flex: none;
  width: 64px;
  color: var(--hz-muted);
  font-size: 13px;
}

dd {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--hz-ink, #16332e);
  word-break: break-all;
}

.hit {
  width: 100%;
  height: 44px;
  border: 0;
  margin-top: 4px;
}

@media (max-width: 800px) {
  .hint,
  .ok {
    font-size: 15px;
  }

  .reserve :deep(.el-input__wrapper),
  .reserve :deep(.el-input__inner) {
    font-size: 16px;
  }

  .hit {
    height: 44px;
    font-size: 16px;
  }
}
</style>
