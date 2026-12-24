<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Promotion, Refresh, TopRight, Wallet } from '@element-plus/icons-vue'
import * as planApi from '@/api/plan'
import type { PlanOrder, PlanOverview } from '@/api/plan'
import { useSessionStore } from '@/stores/session'
import { useTeamStore } from '@/stores/team'

const router = useRouter()
const session = useSessionStore()
const team = useTeamStore()

const loading = ref(false)
const checking = ref(false)
const overview = ref<PlanOverview | null>(null)
const customAmount = ref<number>(2666)
const activeTab = ref<'orders' | 'logs'>('orders')
const quickAmounts = [100, 500, 1000, 2666, 5332]

let pollTimer: number | undefined

const current = computed(() => overview.value?.current || null)
const balanceUsdt = computed(() => Number(overview.value?.balance?.usdt || 0))
const tgInfo = computed(
  () =>
    overview.value?.telegram || {
      botUsername: 'air666888_bot',
      botUrl: 'https://t.me/air666888_bot',
      bound: false,
      tgUsername: '',
    },
)

const cleanAmount = computed(() => {
  const n = Number(customAmount.value)
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(100000, Math.round(n * 100) / 100)
})

const tgRechargeUrl = computed(() => {
  const base = tgInfo.value.botUrl || 'https://t.me/air666888_bot'
  return base + '?start=recharge_' + cleanAmount.value
})

function formatUsdt(v: number | string | undefined) {
  const n = Number(v || 0)
  if (!Number.isFinite(n)) return '0'
  return Number(n.toFixed(6)).toString()
}

function formatTime(iso: string | null | undefined) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toLocaleString('zh-CN', { hour12: false })
}

function statusTag(status: PlanOrder['status']): { label: string; type: 'warning' | 'success' | 'info' | 'danger' } {
  if (status === 'paid') return { label: '已到账', type: 'success' }
  if (status === 'pending') return { label: '待转账（监控中）', type: 'warning' }
  if (status === 'expired') return { label: '已过期/取消', type: 'info' }
  return { label: '失败', type: 'danger' }
}

function syncSessionPlan(nextCurrent?: PlanOverview['current']) {
  if (!nextCurrent) return
  session.updateUser({
    planCode: nextCurrent.planCode,
    planName: nextCurrent.planName,
    planActive: nextCurrent.planActive,
    planPermanent: nextCurrent.planPermanent,
    planExpiresAt: nextCurrent.planExpiresAt,
  })
}

async function loadOverview(silent = false) {
  if (!silent) loading.value = true
  try {
    const data = await planApi.fetchPlanOverview()
    overview.value = data
    syncSessionPlan(data.current)
  } catch (error) {
    if (!silent) ElMessage.error(error instanceof Error ? error.message : '加载余额信息失败')
  } finally {
    if (!silent) loading.value = false
  }
}

async function onCheckNow() {
  checking.value = true
  try {
    const res = await planApi.checkPlanPayment()
    await loadOverview(true)
    if (res.matched > 0) {
      ElMessage.success('已检测到 ' + res.matched + ' 笔新到账，余额已更新！')
      await team.loadProfile().catch(() => {})
    } else if (res.throttled) {
      ElMessage.info('查询过于频繁，请 10 秒后再试（后台每 25 秒自动监控中）')
    } else {
      ElMessage.info('暂未检测到新到账，余额与订单已刷新')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '查询失败')
  } finally {
    checking.value = false
  }
}

onMounted(() => {
  void loadOverview()
  pollTimer = window.setInterval(() => {
    void loadOverview(true)
  }, 20000)
})

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer)
})
</script>

<template>
  <div class="recharge-page" v-loading="loading">
    <!-- 余额横幅 -->
    <section class="hero">
      <div class="hero-left">
        <div class="hero-label">
          <el-icon><Wallet /></el-icon>
          <span>账户余额</span>
        </div>
        <div class="hero-amount">
          <span class="num">{{ formatUsdt(balanceUsdt) }}</span>
          <span class="unit">USDT</span>
        </div>
        <div class="hero-meta">
          <span class="pill" :class="current?.planActive ? 'on' : ''">{{ current?.planName || '免费档' }}</span>
          <span v-if="current?.planPermanent" class="hero-sub">永久有效</span>
          <span v-else-if="current?.planActive && current?.planExpiresAt" class="hero-sub">
            到期：{{ formatTime(current.planExpiresAt) }}
          </span>
          <span class="hero-sub">
            TG 机器人
            <a :href="tgInfo.botUrl" target="_blank" rel="noopener noreferrer">@{{ tgInfo.botUsername }}</a>
            · {{ tgInfo.bound ? (tgInfo.tgUsername ? '已绑定 @' + tgInfo.tgUsername : '已绑定') : '未绑定' }}
          </span>
        </div>
      </div>
      <div class="hero-right">
        <el-button class="hero-btn" :icon="Refresh" :loading="checking" round @click="onCheckNow">查询到账 / 刷新</el-button>
        <el-button class="hero-btn" round @click="router.push('/home/plan')">套餐开通 / 续费</el-button>
      </div>
    </section>

    <div class="main-grid">
      <!-- 充值 -->
      <section class="panel recharge-panel">
        <div class="panel-head">
          <div>
            <h3>USDT 充值</h3>
            <p>充值统一通过 Telegram 机器人 @{{ tgInfo.botUsername }} 自助完成</p>
          </div>
          <span class="net-tag">USDT · TRC20</span>
        </div>

        <div class="block-label">选择充值金额</div>
        <div class="amount-grid">
          <button
            v-for="amt in quickAmounts"
            :key="amt"
            type="button"
            class="amount-chip"
            :class="{ active: customAmount === amt }"
            @click="customAmount = amt"
          >
            <span class="chip-num">{{ amt }}</span>
            <span class="chip-unit">USDT</span>
            <span v-if="amt === 2666" class="chip-badge">1 个月套餐</span>
          </button>
        </div>

        <div class="block-label">自定义金额</div>
        <div class="custom-line">
          <el-input-number
            v-model="customAmount"
            :min="1"
            :max="100000"
            :precision="2"
            :step="100"
            controls-position="right"
            size="large"
            class="custom-input"
          />
          <span class="custom-unit">USDT</span>
        </div>

        <a :href="tgRechargeUrl" target="_blank" rel="noopener noreferrer" class="cta">
          <el-icon :size="20"><Promotion /></el-icon>
          <span>前往 TG 机器人充值 {{ formatUsdt(cleanAmount) }} USDT</span>
          <el-icon><TopRight /></el-icon>
        </a>
        <p class="cta-tip">点击后将打开 Telegram 机器人，并带上您选择的充值金额。</p>
      </section>

      <!-- 步骤说明 -->
      <section class="panel steps-panel">
        <h3>充值流程</h3>
        <ol class="steps">
          <li>
            <span class="step-no">1</span>
            <div>
              <strong>选择金额并跳转机器人</strong>
              <p>在左侧选择或输入充值金额，点击「前往 TG 机器人充值」。</p>
            </div>
          </li>
          <li>
            <span class="step-no">2</span>
            <div>
              <strong>绑定平台账号</strong>
              <p>首次使用时，机器人会发送注册链接；注册后发送平台账号并确认绑定。</p>
            </div>
          </li>
          <li>
            <span class="step-no">3</span>
            <div>
              <strong>按图片付款</strong>
              <p>机器人会发送收款地址图片与精确应付金额，请按图片上的精确小数金额转账。</p>
            </div>
          </li>
          <li>
            <span class="step-no">4</span>
            <div>
              <strong>自动到账</strong>
              <p>系统每 25 秒监控链上到账，确认后自动更新账户余额，机器人也会通知您。</p>
            </div>
          </li>
        </ol>
        <div class="steps-foot">到账后可在「套餐」页使用余额开通或续费一级团队套餐。</div>
      </section>
    </div>

    <!-- 记录 -->
    <section class="panel records">
      <el-tabs v-model="activeTab">
        <el-tab-pane label="USDT 充值订单" name="orders">
          <el-table :data="overview?.orders || []" size="small" empty-text="暂无充值订单，点击上方前往 TG 机器人发起自助充值">
            <el-table-column prop="order_no" label="订单号" min-width="150" />
            <el-table-column label="应付金额 (USDT)" min-width="130">
              <template #default="{ row }">
                <strong>{{ Number(row.amount).toFixed(4) }}</strong>
              </template>
            </el-table-column>
            <el-table-column label="实收 (USDT)" min-width="110">
              <template #default="{ row }">
                {{ Number(row.received || 0) > 0 ? Number(row.received).toFixed(4) : '—' }}
              </template>
            </el-table-column>
            <el-table-column label="状态" width="140">
              <template #default="{ row }">
                <el-tag size="small" :type="statusTag(row.status).type">{{ statusTag(row.status).label }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="下单时间" min-width="160">
              <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
            </el-table-column>
            <el-table-column label="到账时间" min-width="160">
              <template #default="{ row }">{{ formatTime(row.paid_at) }}</template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
        <el-tab-pane label="余额变动流水" name="logs">
          <el-table :data="overview?.balanceLogs || []" size="small" empty-text="暂无余额流水">
            <el-table-column label="时间" min-width="160">
              <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
            </el-table-column>
            <el-table-column prop="kind" label="类型" width="130" />
            <el-table-column label="变动金额 (USDT)" width="150">
              <template #default="{ row }">
                <span :class="Number(row.amount) >= 0 ? 'amt-plus' : 'amt-minus'">
                  {{ Number(row.amount) >= 0 ? '+' : '' }}{{ formatUsdt(row.amount) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="变动后余额" width="150">
              <template #default="{ row }">{{ formatUsdt(row.balance_after) }} USDT</template>
            </el-table-column>
            <el-table-column prop="remark" label="说明" min-width="220" />
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </section>
  </div>
</template>

<style scoped>
.recharge-page {
  max-width: 1180px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
  padding: 26px 30px;
  border-radius: 20px;
  color: #fff;
  background:
    radial-gradient(circle at 85% 20%, rgba(56, 189, 248, 0.35), transparent 45%),
    linear-gradient(135deg, #0f172a 0%, #1e3a8a 55%, #2563eb 100%);
  box-shadow: 0 18px 40px rgba(30, 58, 138, 0.22);
}

.hero-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  color: #bfdbfe;
}

.hero-amount {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 6px 0 12px;
}

.hero-amount .num {
  font-size: 44px;
  font-weight: 800;
  letter-spacing: -0.5px;
}

.hero-amount .unit {
  font-size: 16px;
  font-weight: 600;
  color: #bfdbfe;
}

.hero-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 13px;
}

.hero-sub {
  color: #dbeafe;
}

.hero-sub a {
  color: #fff;
  font-weight: 600;
  text-decoration: none;
}

.pill {
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  font-weight: 600;
}

.pill.on {
  background: rgba(34, 197, 94, 0.35);
}

.hero-right {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.hero-btn {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.35);
  color: #fff;
}

.hero-btn:hover,
.hero-btn:focus {
  background: rgba(255, 255, 255, 0.24);
  border-color: #fff;
  color: #fff;
}

.main-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 18px;
}

@media (max-width: 960px) {
  .main-grid {
    grid-template-columns: 1fr;
  }
}

.panel {
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 18px;
  padding: 24px;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.04);
}

.panel h3 {
  margin: 0;
  font-size: 18px;
  color: #0f172a;
}

.panel-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 18px;
}

.panel-head p {
  margin: 6px 0 0;
  font-size: 13px;
  color: #64748b;
}

.net-tag {
  flex: none;
  padding: 4px 10px;
  border-radius: 999px;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 12px;
  font-weight: 700;
}

.block-label {
  font-size: 13px;
  font-weight: 600;
  color: #475569;
  margin: 6px 0 10px;
}

.amount-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 18px;
}

@media (max-width: 720px) {
  .amount-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

.amount-chip {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 74px;
  border: 1.5px solid #e2e8f0;
  border-radius: 14px;
  background: #f8fafc;
  cursor: pointer;
  transition: all 0.15s ease;
  color: #0f172a;
}

.amount-chip:hover {
  border-color: #93c5fd;
  background: #eff6ff;
}

.amount-chip.active {
  border-color: #2563eb;
  background: linear-gradient(180deg, #eff6ff, #dbeafe);
  box-shadow: 0 6px 16px rgba(37, 99, 235, 0.18);
}

.chip-num {
  font-size: 20px;
  font-weight: 700;
}

.chip-unit {
  font-size: 11px;
  color: #64748b;
}

.chip-badge {
  position: absolute;
  top: -9px;
  right: -4px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #f97316;
  color: #fff;
  font-size: 10px;
  font-weight: 600;
}

.custom-line {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 22px;
}

.custom-input {
  width: 220px;
}

.custom-unit {
  color: #64748b;
  font-size: 14px;
}

.cta {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 54px;
  border-radius: 14px;
  text-decoration: none;
  color: #fff;
  font-size: 17px;
  font-weight: 700;
  background: linear-gradient(135deg, #229ed9, #2563eb);
  box-shadow: 0 12px 26px rgba(37, 99, 235, 0.28);
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}

.cta:hover {
  transform: translateY(-1px);
  box-shadow: 0 16px 30px rgba(37, 99, 235, 0.34);
  color: #fff;
}

.cta-tip {
  margin: 10px 0 0;
  text-align: center;
  font-size: 12px;
  color: #94a3b8;
}

.steps-panel h3 {
  margin-bottom: 16px;
}

.steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.steps li {
  display: flex;
  gap: 12px;
}

.step-no {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #eff6ff;
  color: #2563eb;
  font-weight: 700;
  font-size: 13px;
}

.steps strong {
  font-size: 14px;
  color: #0f172a;
}

.steps p {
  margin: 4px 0 0;
  font-size: 13px;
  color: #64748b;
  line-height: 1.6;
}

.steps-foot {
  margin-top: 18px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #f0fdf4;
  color: #15803d;
  font-size: 13px;
}

.amt-plus {
  color: #16a34a;
  font-weight: 600;
}

.amt-minus {
  color: #dc2626;
  font-weight: 600;
}
</style>
