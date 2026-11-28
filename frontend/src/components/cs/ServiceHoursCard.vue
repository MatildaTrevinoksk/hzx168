<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { ServiceHoursFields } from '@/types'

const props = defineProps<{
  serviceStart?: string
  serviceEnd?: string
  saving?: boolean
  save: (payload: ServiceHoursFields) => Promise<void>
}>()

const start = ref(props.serviceStart || '09:00')
const end = ref(props.serviceEnd || '21:00')
const pending = ref(false)

watch(
  () => [props.serviceStart, props.serviceEnd] as const,
  () => {
    start.value = props.serviceStart || '09:00'
    end.value = props.serviceEnd || '21:00'
  },
)

const allDay = computed(() => start.value === end.value)

async function persist(nextStart: string, nextEnd: string) {
  if (!nextStart || !nextEnd) return
  if (nextStart === (props.serviceStart || '09:00') && nextEnd === (props.serviceEnd || '21:00')) return
  pending.value = true
  try {
    await props.save({ serviceStart: nextStart, serviceEnd: nextEnd })
    ElMessage.success('服务时间已更新')
  } catch (error) {
    start.value = props.serviceStart || '09:00'
    end.value = props.serviceEnd || '21:00'
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    pending.value = false
  }
}

function onTimeChange() {
  persist(start.value, end.value)
}

async function onAllDay(value: string | number | boolean) {
  if (value) {
    const next = start.value || '00:00'
    start.value = next
    end.value = next
    await persist(next, next)
    return
  }
  start.value = '09:00'
  end.value = '21:00'
  await persist('09:00', '21:00')
}
</script>

<template>
  <el-card shadow="never" class="hours-card">
    <div class="head">
      <div>
        <h3>服务时间</h3>
        <p>按东八区计算，默认 09:00-21:00。非在线时间访客无法发起咨询；开始和结束相同表示全天在线。</p>
      </div>
      <div class="switch">
        <el-switch :model-value="allDay" :disabled="saving || pending" @change="onAllDay" />
        <span>{{ allDay ? '全天在线' : '按时段接待' }}</span>
      </div>
    </div>
    <div class="fields">
      <div class="time-field">
        <label>开始时间</label>
        <el-time-picker
          v-model="start"
          format="HH:mm"
          value-format="HH:mm"
          placeholder="09:00"
          :clearable="false"
          :disabled="saving || pending || allDay"
          @change="onTimeChange"
        />
      </div>
      <div class="time-field">
        <label>结束时间</label>
        <el-time-picker
          v-model="end"
          format="HH:mm"
          value-format="HH:mm"
          placeholder="21:00"
          :clearable="false"
          :disabled="saving || pending || allDay"
          @change="onTimeChange"
        />
      </div>
    </div>
  </el-card>
</template>

<style scoped>
.hours-card {
  border: 1px solid var(--hz-line);
  border-radius: 16px;
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

h3 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 700;
}

p {
  margin: 0;
  color: var(--hz-muted);
  font-size: 13px;
  line-height: 1.6;
}

.switch {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  color: var(--hz-muted);
  font-size: 13px;
  padding-top: 2px;
}

.fields {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 16px 24px;
}

.time-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

label {
  font-size: 13px;
  color: var(--hz-ink);
}

.time-field :deep(.el-date-editor) {
  width: 160px;
}

@media (max-width: 800px) {
  .head {
    flex-direction: column;
  }

  .time-field :deep(.el-date-editor) {
    width: 100%;
  }
}
</style>
