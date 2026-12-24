<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, Close, Refresh, TopRight, Wallet } from '@element-plus/icons-vue'
import * as planApi from '@/api/plan'
import type { PlanOrder, PlanOverview } from '@/api/plan'
import { useSessionStore } from '@/stores/session'
import { useTeamStore } from '@/stores/team'

const route = useRoute()
const router = useRouter()
function goRecharge() {
  void router.push('/home/recharge')
}
const session = useSessionStore()
const team = useTeamStore()

const loading = ref(false)
const checking = ref(false)
const buying = ref(false)
const overview = ref<PlanOverview | null>(null)
const selectedMonths = ref<number>(1)
const activeTab = ref<'orders' | 'logs'>('orders')


let pollTimer: number | undefined

const lockedNotice = computed(() => route.query.locked === '1')
const current = computed(() => overview.value?.current || null)
const balanceUsdt = computed(() => Number(overview.value?.balance?.usdt || 0))
const tgInfo = computed(() => overview.value?.telegram || {
  botUsername: 'air666888_bot',
  botUrl: 'https://t.me/air666888_bot',
  bound: false,
  tgUsername: '',
})



const proCost = computed(() => 2666 * selectedMonths.value)
const canAffordPro = computed(() => balanceUsdt.value + 1e-9 >= proCost.value)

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
    if (!silent) ElMessage.error(error instanceof Error ? error.message : '加载套餐与余额信息失败')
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
      ElMessage.success(`已检测到 ${res.matched} 笔新到账，余额已更新！`)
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

async function onBuyWithBalance() {
  if (!canAffordPro.value) {
    ElMessage.warning(`余额不足，当前余额 ${formatUsdt(balanceUsdt.value)} USDT，需 ${proCost.value} USDT，请先前往 TG 机器人充值`)
    return
  }
  try {
    await ElMessageBox.confirm(
      `确认使用账户余额扣除 ${proCost.value} USDT，开通/续费一级团队套餐（${selectedMonths.value} 个月 / ${selectedMonths.value * 30} 天）？`,
      '余额开通套餐',
      { type: 'info', confirmButtonText: '确认开通', cancelButtonText: '取消' },
    )
  } catch {
    return
  }

  buying.value = true
  try {
    const res = await planApi.buyPlanWithBalance(selectedMonths.value)
    syncSessionPlan(res.current)
    await Promise.all([loadOverview(true), team.loadProfile().catch(() => {})])
    ElMessage.success('套餐开通/续费成功！已解锁全部一级团队功能')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '开通失败')
  } finally {
    buying.value = false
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
  <div class="plan-page" v-loading="loading">
    <el-alert
      v-if="lockedNotice && current && !current.planActive"
      type="warning"
      show-icon
      :closable="false"
      class="mb16"
      title="当前为免费档位，对话、客服管理、防洪域名池与话务页功能暂不可用"
      description="您可以免费使用微信域名检测；前往「充值」通过 TG 机器人自助充值后，使用余额开通 2666 USDT/月 一级团队套餐即可解锁全部功能。"
    />

    <!-- 顶部概览：余额 + 当前套餐 + TG 自助充值 -->
    <div class="top-grid mb16">
      <el-card shadow="never" class="balance-card">
        <div class="card-head">
          <div class="card-title">
            <el-icon><Wallet /></el-icon>
            <span>账户余额（USDT）</span>
          </div>
          <el-button size="small" :icon="Refresh" :loading="checking" @click="onCheckNow">
            查询到账 / 刷新
          </el-button>
        </div>

        <div class="balance-amount">
          <span class="num">{{ formatUsdt(balanceUsdt) }}</span>
          <span class="unit">USDT</span>
        </div>

        <div class="plan-meta">
          <el-tag :type="current?.planActive ? 'success' : 'info'" effect="dark">
            {{ current?.planName || '免费档' }}
          </el-tag>
          <span v-if="current?.planPermanent" class="meta-text">永久有效</span>
          <span v-else-if="current?.planActive && current?.planExpiresAt" class="meta-text">
            到期：{{ formatTime(current.planExpiresAt) }}
          </span>
          <span v-else class="meta-text">免费档仅支持微信域名检测</span>
        </div>

        <div class="tg-status">
          <span>TG 机器人：</span>
          <a :href="tgInfo.botUrl" target="_blank" rel="noopener noreferrer" class="tg-link">
            @{{ tgInfo.botUsername }}
          </a>
          <el-tag size="small" :type="tgInfo.bound ? 'success' : 'warning'" class="ml8">
            {{ tgInfo.bound ? (tgInfo.tgUsername ? `已绑定 @${tgInfo.tgUsername}` : '已绑定 TG') : '未绑定 TG' }}
          </el-tag>
        </div>
      </el-card>

      <el-card shadow="never" class="recharge-card plan-balance-card">
        <div class="card-head">
          <div class="card-title">
            <el-icon><Wallet /></el-icon>
            <span>账户余额</span>
          </div>
          <el-tag size="small" type="primary" effect="plain">充值通过 TG 机器人自助完成</el-tag>
        </div>
        <div class="balance-amount">
          <span class="num">{{ formatUsdt(balanceUsdt) }}</span>
          <span class="unit">USDT</span>
        </div>
        <p class="tip-text">
          余额可用于开通或续费一级团队套餐（2666 USDT / 月）。余额不足时，请前往「充值」页通过 TG 机器人 @{{ tgInfo.botUsername }} 自助充值。
        </p>
        <div class="plan-balance-actions">
          <el-button type="primary" size="large" :icon="TopRight" @click="goRecharge">前往充值</el-button>
        </div>
      </el-card>
    </div>

    <!-- 两档套餐 -->
    <div class="plans-grid mb16">
      <el-card shadow="never" class="plan-card" :class="{ active: current?.planCode === 'free' }">
        <div class="plan-header">
          <div>
            <h3>免费档（默认档位）</h3>
            <p class="plan-desc">开放注册即享一级团队默认档位，可先体验微信域名检测</p>
          </div>
          <div class="plan-price">
            <span class="price-num">0</span>
            <span class="price-unit">USDT</span>
          </div>
        </div>
        <ul class="feat-list">
          <li class="ok"><el-icon><Check /></el-icon> 免费使用微信域名检测</li>
          <li class="no"><el-icon><Close /></el-icon> 对话功能不可用</li>
          <li class="no"><el-icon><Close /></el-icon> 客服管理、固定链接与防洪域名池不可用</li>
          <li class="no"><el-icon><Close /></el-icon> 独立话务页不可用</li>
        </ul>
      </el-card>

      <el-card shadow="never" class="plan-card pro" :class="{ active: current?.planCode === 'pro' }">
        <div class="plan-header">
          <div>
            <h3>一级团队套餐</h3>
            <p class="plan-desc">开通后与正常一级团队完全一致，解锁全部核心业务能力</p>
          </div>
          <div class="plan-price">
            <span class="price-num">2666</span>
            <span class="price-unit">USDT / 月（30天）</span>
          </div>
        </div>
        <ul class="feat-list">
          <li class="ok"><el-icon><Check /></el-icon> 无限制使用对话</li>
          <li class="ok"><el-icon><Check /></el-icon> 无限制坐席</li>
          <li class="ok"><el-icon><Check /></el-icon> 防洪域名池 + 三层轮询</li>
          <li class="ok"><el-icon><Check /></el-icon> 独立话务页（支持网页电话互打）</li>
          <li class="ok"><el-icon><Check /></el-icon> 微信域名检测</li>
        </ul>

        <div class="buy-bar">
          <el-select v-model="selectedMonths" style="width: 120px">
            <el-option :value="1" label="1 个月" />
            <el-option :value="3" label="3 个月" />
            <el-option :value="6" label="6 个月" />
            <el-option :value="12" label="12 个月" />
          </el-select>
          <el-button
            type="success"
            :loading="buying"
            :disabled="!canAffordPro"
            @click="onBuyWithBalance"
          >
            使用余额开通/续费（{{ proCost }} USDT）
          </el-button>
          <el-button
            v-if="!canAffordPro"
            type="primary"
            plain
            :icon="TopRight"
            @click="goRecharge"
          >
            去 TG 充值 {{ proCost }} U
          </el-button>
        </div>
      </el-card>
    </div>

    <!-- 订单记录 & 余额流水 -->
    <el-card shadow="never">
      <el-tabs v-model="activeTab">
        <el-tab-pane label="USDT 订单" name="orders">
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
                <el-tag size="small" :type="statusTag(row.status).type">
                  {{ statusTag(row.status).label }}
                </el-tag>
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
            <el-table-column prop="kind" label="类型" width="120" />
            <el-table-column label="变动金额 (USDT)" width="140">
              <template #default="{ row }">
                <span :class="Number(row.amount) >= 0 ? 'amt-plus' : 'amt-minus'">
                  {{ Number(row.amount) >= 0 ? '+' : '' }}{{ formatUsdt(row.amount) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="变动后余额" width="140">
              <template #default="{ row }">{{ formatUsdt(row.balance_after) }} USDT</template>
            </el-table-column>
            <el-table-column prop="remark" label="说明" min-width="220" />
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </el-card>
  </div>
</template>

<style scoped>
.plan-page {
  max-width: 1180px;
  margin: 0 auto;
}

.mb16 {
  margin-bottom: 16px;
}

.ml8 {
  margin-left: 8px;
}

.top-grid {
  display: grid;
  grid-template-columns: 360px 1fr;
  gap: 16px;
}

.plans-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

@media (max-width: 960px) {
  .top-grid,
  .plans-grid {
    grid-template-columns: 1fr;
  }
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.card-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  font-weight: 600;
}

.balance-amount {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 8px 0 14px;
}

.balance-amount .num {
  font-size: 36px;
  font-weight: 700;
  color: #0f172a;
}

.balance-amount .unit {
  font-size: 15px;
  font-weight: 600;
  color: #2563eb;
}

.plan-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.meta-text {
  font-size: 13px;
  color: #64748b;
}

.tg-status {
  font-size: 13px;
  color: #475569;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}

.tg-link {
  color: #2563eb;
  font-weight: 600;
  text-decoration: none;
}

.quick-row,
.custom-row,
.addr-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.field-label {
  font-size: 13px;
  color: #475569;
  min-width: 78px;
}

.unit-small {
  font-size: 13px;
  color: #64748b;
  margin-right: 6px;
}

.plan-balance-actions {
  margin-top: 14px;
}

.addr-code {
  background: #f1f5f9;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 13px;
  color: #0f172a;
}

.muted {
  font-size: 13px;
  color: #64748b;
}

.tip-text {
  margin: 0;
  font-size: 12px;
  color: #64748b;
  line-height: 1.6;
}

.plan-card {
  border: 1px solid #e2e8f0;
}

.plan-card.active {
  border-color: #2563eb;
}

.plan-card.pro {
  background: linear-gradient(180deg, #f8fbff 0%, #ffffff 45%);
}

.plan-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.plan-header h3 {
  margin: 0 0 4px;
  font-size: 18px;
}

.plan-desc {
  margin: 0;
  font-size: 13px;
  color: #64748b;
}

.plan-price {
  text-align: right;
  white-space: nowrap;
}

.price-num {
  font-size: 28px;
  font-weight: 700;
  color: #2563eb;
}

.price-unit {
  display: block;
  font-size: 12px;
  color: #64748b;
}

.feat-list {
  list-style: none;
  padding: 0;
  margin: 0 0 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.feat-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}

.feat-list li.ok {
  color: #0f172a;
}

.feat-list li.ok .el-icon {
  color: #16a34a;
}

.feat-list li.no {
  color: #94a3b8;
}

.buy-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 12px;
  border-top: 1px dashed #e2e8f0;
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
