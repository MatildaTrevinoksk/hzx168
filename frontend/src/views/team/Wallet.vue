<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import QRCode from 'qrcode'
import * as wallet from '@/api/wallet'
import type { BalanceLog, UsdtOrder } from '@/api/wallet'

const balance = ref({ usdt: 0, cny: 0 })
const logs = ref<BalanceLog[]>([])
const logTotal = ref(0)
const logPage = ref(1)
const loadingLogs = ref(false)

const orders = ref<UsdtOrder[]>([])
const orderTotal = ref(0)
const orderPage = ref(1)

const tab = ref<'recharge' | 'logs'>('recharge')

const KIND_LABEL: Record<string, string> = {
  recharge: '充值',
  purchase: '购买域名',
  refund: '退款',
  adjust: '管理员调整',
}

// ---- 充值弹窗 ----
const dlg = reactive({
  visible: false,
  step: 1 as 1 | 2,
  amount: 100,
  creating: false,
  order: null as UsdtOrder | null,
  qr: '',
  txid: '',
  claiming: false,
})

async function loadBalance() {
  try {
    balance.value = await wallet.fetchWalletBalance()
  } catch (e: any) {
    ElMessage.error(e?.message || '加载余额失败')
  }
}

async function loadLogs() {
  loadingLogs.value = true
  try {
    const r = await wallet.fetchBalanceLogs({ page: logPage.value, pageSize: 20 })
    logs.value = r.items
    logTotal.value = r.total
  } catch (e: any) {
    ElMessage.error(e?.message || '加载流水失败')
  } finally {
    loadingLogs.value = false
  }
}

async function loadOrders() {
  try {
    const r = await wallet.fetchUsdtOrders({ page: orderPage.value, pageSize: 20 })
    orders.value = r.items
    orderTotal.value = r.total
  } catch (e: any) {
    /* ignore */
  }
}

function openRecharge() {
  dlg.visible = true
  dlg.step = 1
  dlg.amount = 100
  dlg.order = null
  dlg.qr = ''
  dlg.txid = ''
}

async function createOrder() {
  if (!(dlg.amount > 0)) return ElMessage.warning('请输入金额')
  dlg.creating = true
  try {
    const o = await wallet.createUsdtRecharge(dlg.amount)
    dlg.order = o
    dlg.step = 2
    dlg.qr = await QRCode.toDataURL(o.address, { width: 220, margin: 1, color: { dark: '#1f2d3d', light: '#ffffff' } })
    await loadOrders()
  } catch (e: any) {
    ElMessage.error(e?.message || '创建失败')
  } finally {
    dlg.creating = false
  }
}

function copy(text: string, label: string) {
  navigator.clipboard?.writeText(text).then(() => ElMessage.success(label + ' 已复制')).catch(() => {})
}

async function submitTxid() {
  if (!dlg.order) return
  if (!dlg.txid.trim()) return ElMessage.warning('请粘贴 txid')
  dlg.claiming = true
  try {
    await wallet.claimUsdtOrder(dlg.order.id, dlg.txid.trim())
    ElMessage.success('已确认到账')
    dlg.visible = false
    await Promise.all([loadBalance(), loadLogs(), loadOrders()])
  } catch (e: any) {
    ElMessage.error(e?.message || '确认失败')
  } finally {
    dlg.claiming = false
  }
}

onMounted(() => {
  loadBalance()
  loadLogs()
  loadOrders()
})
</script>

<template>
  <div class="page">
    <el-card shadow="never" class="bal-card">
      <div class="bal-row">
        <div class="bal-main">
          <span class="label">USDT 余额</span>
          <span class="value">{{ Number(balance.usdt).toFixed(2) }}<small>U</small></span>
        </div>
        <div class="bal-actions">
          <el-button type="primary" @click="openRecharge">充值 USDT</el-button>
          <el-button @click="loadBalance">刷新</el-button>
        </div>
      </div>
      <p class="hint">购买域名从余额扣 U，余额不足请先充值。</p>
    </el-card>

    <el-tabs v-model="tab">
      <el-tab-pane label="充值记录" name="recharge">
        <el-table :data="orders" empty-text="还没有充值记录">
          <el-table-column label="订单号" width="170" prop="order_no" />
          <el-table-column label="应付" width="120">
            <template #default="{ row }">{{ Number(row.amount).toFixed(6) }} U</template>
          </el-table-column>
          <el-table-column label="实收" width="120">
            <template #default="{ row }">{{ row.received > 0 ? Number(row.received).toFixed(6) + ' U' : '—' }}</template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-tag size="small" :type="row.status === 'paid' ? 'success' : 'warning'">
                {{ row.status === 'paid' ? '已到账' : '待付款' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="txid" min-width="180">
            <template #default="{ row }">
              <span class="mono">{{ row.txid || '—' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="创建时间" width="170">
            <template #default="{ row }">{{ new Date(row.created_at).toLocaleString() }}</template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="余额流水" name="logs">
        <el-table v-loading="loadingLogs" :data="logs" empty-text="还没有流水">
          <el-table-column label="类型" width="120">
            <template #default="{ row }">{{ KIND_LABEL[row.kind] || row.kind }}</template>
          </el-table-column>
          <el-table-column label="变动" width="130">
            <template #default="{ row }">
              <span :class="Number(row.amount) > 0 ? 'plus' : 'minus'">
                {{ Number(row.amount) > 0 ? '+' : '' }}{{ Number(row.amount).toFixed(2) }} {{ row.currency }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="余额" width="120">
            <template #default="{ row }">{{ Number(row.balance_after).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column label="说明" min-width="200" prop="remark" />
          <el-table-column label="时间" width="170">
            <template #default="{ row }">{{ new Date(row.created_at).toLocaleString() }}</template>
          </el-table-column>
        </el-table>
        <div class="pager">
          <el-pagination layout="prev, pager, next" :current-page="logPage" :page-size="20" :total="logTotal" @current-change="(p: number) => { logPage = p; loadLogs() }" />
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="dlg.visible" title="充值 USDT" width="480px">
      <div v-if="dlg.step === 1">
        <el-form label-width="80px">
          <el-form-item label="充值金额">
            <el-input-number v-model="dlg.amount" :min="1" :max="100000" :precision="2" style="width: 100%" />
          </el-form-item>
        </el-form>
        <p class="hint">系统会生成一个带随机尾数的金额，用于在链上识别你的转账。</p>
      </div>

      <div v-else-if="dlg.order" class="pay-box">
        <p class="pay-tip">请向下面地址转入 <b>{{ Number(dlg.order.amount).toFixed(6) }} USDT</b>（TRC20）</p>
        <img :src="dlg.qr" alt="收款二维码" class="qr" />
        <div class="addr-row">
          <span class="mono">{{ dlg.order.address }}</span>
          <el-button size="small" @click="copy(dlg.order!.address, '地址')">复制地址</el-button>
        </div>
        <div class="addr-row">
          <span class="mono">金额 {{ Number(dlg.order.amount).toFixed(6) }}</span>
          <el-button size="small" @click="copy(String(Number(dlg.order!.amount).toFixed(6)), '金额')">复制金额</el-button>
        </div>
        <el-alert type="warning" :closable="false" show-icon style="margin-top: 10px">
          必须使用 <b>TRC20</b> 网络，金额要一模一样（含尾巴小数），否则无法自动识别。
        </el-alert>
        <div class="txid-box">
          <el-input v-model="dlg.txid" placeholder="转账后把 txid 粘贴到这里" />
          <el-button type="primary" :loading="dlg.claiming" @click="submitTxid">我已付款</el-button>
        </div>
      </div>

      <template #footer>
        <el-button v-if="dlg.step === 1" @click="dlg.visible = false">取消</el-button>
        <el-button v-if="dlg.step === 1" type="primary" :loading="dlg.creating" @click="createOrder">生成收款信息</el-button>
        <el-button v-else @click="dlg.visible = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.bal-card { border-radius: 12px; margin-bottom: 14px; }
.bal-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.bal-main { display: flex; flex-direction: column; gap: 4px; }
.label { font-size: 12px; color: #8a97a6; }
.value { font-size: 28px; font-weight: 700; color: #1f2d3d; }
.value small { font-size: 14px; margin-left: 4px; color: #8a97a6; font-weight: 400; }
.bal-actions { display: flex; gap: 8px; }
.hint { margin: 10px 0 0; font-size: 12px; color: #8a97a6; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; }
.plus { color: #2aa76a; font-weight: 600; }
.minus { color: #e2483d; font-weight: 600; }
.pager { display: flex; justify-content: center; margin-top: 14px; }
.pay-box { display: flex; flex-direction: column; align-items: center; gap: 10px; }
.pay-tip { margin: 0; font-size: 13px; color: #6b7c7c; }
.qr { width: 200px; height: 200px; border: 1px solid #eef1f4; border-radius: 8px; }
.addr-row { display: flex; align-items: center; gap: 8px; width: 100%; justify-content: center; }
.txid-box { display: flex; gap: 8px; width: 100%; margin-top: 8px; }
</style>
