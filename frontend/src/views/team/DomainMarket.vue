<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import * as api from '@/api/domain-shop'
import * as wallet from '@/api/wallet'
import type { DomainOrder, DomainProduct } from '@/api/domain-shop'

const tab = ref<'market' | 'orders'>('market')

const loading = ref(false)
const items = ref<DomainProduct[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 24
const q = ref('')
const overview = ref<any>(null)
const myBalance = ref(0)
const agents = ref<api.TeamAgent[]>([])
const pickedAgentId = ref<number | undefined>(undefined)

async function loadAgents() {
  try {
    const r = await api.fetchTeamAgents()
    agents.value = r.items
    if (!pickedAgentId.value && r.items.length) pickedAgentId.value = r.items[0].id
  } catch {
    agents.value = []
  }
}
const picked = ref<number[]>([])
const batch = reactive({
  visible: false,
  contact: '',
  remark: '',
  submitting: false,
})

const pickedItems = computed(() => items.value.filter((x) => picked.value.includes(x.id)))
const pickedTotal = computed(() => pickedItems.value.reduce((sum, x) => sum + Number(x.price), 0))
const allPicked = computed(() => items.value.length > 0 && picked.value.length === items.value.length)

function togglePick(id: number) {
  const i = picked.value.indexOf(id)
  if (i >= 0) picked.value.splice(i, 1)
  else picked.value.push(id)
}

function toggleAll() {
  picked.value = allPicked.value ? [] : items.value.map((x) => x.id)
}

function openBatch() {
  if (!picked.value.length) return ElMessage.warning('请先选择域名')
  batch.contact = ''
  batch.remark = ''
  batch.visible = true
}

async function submitBatch() {
  if (!batch.contact.trim()) return ElMessage.warning('请填联系方式')
  batch.submitting = true
  try {
    if (!pickedAgentId.value) return ElMessage.warning('请先选择客服')
    const r = await api.placeBatchOrder({
      items: picked.value.map((id) => ({ productId: id })),
      contact: batch.contact.trim(),
      remark: batch.remark.trim(),
      agentId: pickedAgentId.value,
    })
    batch.visible = false
    picked.value = []
    ElMessage.success(`已购买 ${r.count} 个，扣 ${Number(r.total).toFixed(2)} U，余额 ${Number(r.balanceAfter).toFixed(2)} U`)
    await Promise.all([loadProducts(), loadOverview(), loadOrders(), loadBalance()])
  } catch (e: any) {
    ElMessage.error(e?.message || '批量购买失败')
  } finally {
    batch.submitting = false
  }
}

const ORDER_LABEL: Record<string, string> = {
  pending: '待付款',
  paid: '已付款',
  delivered: '已交付',
  cancelled: '已取消',
}

async function loadBalance() {
  try {
    const b = await wallet.fetchWalletBalance()
    myBalance.value = Number(b.usdt)
  } catch {
    myBalance.value = 0
  }
}

async function loadOverview() {
  try {
    overview.value = await api.fetchMarketOverview()
  } catch {
    overview.value = null
  }
}

async function loadProducts() {
  loading.value = true
  try {
    const r = await api.fetchMarketProducts({ q: q.value || undefined, page: page.value, pageSize })
    items.value = r.items
    total.value = r.total
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    loading.value = false
  }
}

// ---- 下单 ----
const buy = reactive({
  visible: false,
  product: null as DomainProduct | null,
  contact: '',
  remark: '',
  submitting: false,
})

function openBuy(p: DomainProduct) {
  buy.product = p
  buy.contact = ''
  buy.remark = ''
  buy.visible = true
}

async function confirmBuy() {
  if (!buy.product) return
  if (!buy.contact.trim()) return ElMessage.warning('请填联系方式，方便交付')
  buy.submitting = true
  try {
    if (!pickedAgentId.value) return ElMessage.warning('请先选择客服')
    const r = await api.placeDomainOrder({
      productId: buy.product.id,
      contact: buy.contact.trim(),
      remark: buy.remark.trim(),
      agentId: pickedAgentId.value,
    })
    buy.visible = false
    ElMessage.success(`下单成功，订单号 ${r.order.order_no}`)
    await Promise.all([loadProducts(), loadOverview(), loadOrders()])
  } catch (e: any) {
    ElMessage.error(e?.message || '下单失败')
  } finally {
    buy.submitting = false
  }
}

// ---- 我的订单 ----
const orderLoading = ref(false)
const orders = ref<DomainOrder[]>([])
const orderTotal = ref(0)
const orderPage = ref(1)

async function loadOrders() {
  orderLoading.value = true
  try {
    const r = await api.fetchMyOrders({ page: orderPage.value, pageSize: 20 })
    orders.value = r.items
    orderTotal.value = r.total
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    orderLoading.value = false
  }
}

function copyOrderNo(no: string) {
  navigator.clipboard?.writeText(no).then(() => ElMessage.success('已复制订单号')).catch(() => {})
}

onMounted(() => {
  loadAgents()
  loadBalance()
  loadOverview()
  loadProducts()
  loadOrders()
})
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>域名商城</h1>
        <p class="sub">选好域名下单，我们会联系你完成付款和过户</p>
      </div>
      <div class="bal-tip">
        <span class="muted">我的余额</span>
        <strong :class="myBalance > 0 ? 'ok' : ''">{{ myBalance.toFixed(2) }} U</strong>
        <el-button size="small" text type="primary" @click="$router.push('/home/wallet')">去充值</el-button>
      </div>
      <div class="stats" v-if="overview">
        <div class="stat">
          <span class="n">{{ overview.on_sale }}</span>
          <span class="l">在售</span>
        </div>
        <div class="stat">
          <span class="n">{{ overview.sold }}</span>
          <span class="l">已售</span>
        </div>
        <div class="stat">
          <span class="n">{{ overview.min_price ? Number(overview.min_price).toFixed(0) : '—' }}</span>
          <span class="l">最低价</span>
        </div>
      </div>
    </header>

    <el-tabs v-model="tab">
      <el-tab-pane label="选购" name="market">
        <div class="toolbar">
          <el-input v-model="q" placeholder="搜索域名/标签" clearable style="width: 240px" @keyup.enter="loadProducts" />
          <el-button type="primary" @click="loadProducts">搜索</el-button>
          <el-button @click="toggleAll">{{ allPicked ? '取消全选' : '全选本页' }}</el-button>
          <el-button type="success" :disabled="!picked.length" @click="openBatch">
            批量购买 ({{ picked.length }})
          </el-button>
          <span class="muted" v-if="picked.length">
            已选 {{ picked.length }} 个，合计 <b class="price">{{ pickedTotal.toFixed(2) }}</b> U
          </span>
          <span class="muted" v-else>共 {{ total }} 个在售域名</span>
        </div>

        <div class="grid" v-loading="loading">
          <el-empty v-if="!loading && !items.length" description="暂时没有在售域名" style="grid-column: 1 / -1" />
          <div v-for="p in items" :key="p.id" class="card">
            <div class="card-top">
              <el-checkbox :model-value="picked.includes(p.id)" @change="togglePick(p.id)" />
              <strong class="domain">{{ p.domain }}</strong>
              <span class="badge" v-if="p.tags">{{ p.tags.split(',')[0] }}</span>
            </div>
            <p class="title" v-if="p.title">{{ p.title }}</p>
            <p class="intro" v-if="p.intro">{{ p.intro }}</p>
            <div class="card-bottom">
              <span class="price">{{ Number(p.price).toFixed(2) }}<small>元</small></span>
              <el-button type="primary" size="small" @click="openBuy(p)">立即购买</el-button>
            </div>
          </div>
        </div>

        <div class="pager" v-if="total > pageSize">
          <el-pagination layout="prev, pager, next" :current-page="page" :page-size="pageSize" :total="total" @current-change="(p: number) => { page = p; loadProducts() }" />
        </div>
      </el-tab-pane>

      <el-tab-pane label="我的订单" name="orders">
        <el-table v-loading="orderLoading" :data="orders" empty-text="还没有订单">
          <el-table-column label="订单号" width="170">
            <template #default="{ row }">
              <el-link :underline="false" @click="copyOrderNo(row.order_no)">{{ row.order_no }}</el-link>
            </template>
          </el-table-column>
          <el-table-column label="域名" min-width="160" prop="domain" />
          <el-table-column label="金额" width="100">
            <template #default="{ row }">{{ Number(row.price).toFixed(2) }} 元</template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-tag size="small" :type="row.status === 'delivered' ? 'success' : row.status === 'cancelled' ? 'info' : 'warning'">
                {{ ORDER_LABEL[row.status] || row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="下单时间" width="170">
            <template #default="{ row }">{{ new Date(row.created_at).toLocaleString() }}</template>
          </el-table-column>
          <el-table-column label="备注" min-width="140" prop="remark" />
        </el-table>

        <div class="pager" v-if="orderTotal > 20">
          <el-pagination layout="prev, pager, next" :current-page="orderPage" :page-size="20" :total="orderTotal" @current-change="(p: number) => { orderPage = p; loadOrders() }" />
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="batch.visible" title="批量购买" width="560px">
      <div class="batch-summary">
        <span>已选 <b>{{ pickedItems.length }}</b> 个</span>
        <span>合计 <b class="price">{{ pickedTotal.toFixed(2) }}</b> U</span>
        <span>余额 <b :class="myBalance >= pickedTotal ? 'bal-ok' : 'warn'">{{ myBalance.toFixed(2) }}</b> U</span>
      </div>
      <el-table :data="pickedItems" size="small" max-height="200" style="margin: 10px 0">
        <el-table-column label="域名" min-width="170" prop="domain" />
        <el-table-column label="价格" width="100">
          <template #default="{ row }">{{ Number(row.price).toFixed(2) }} U</template>
        </el-table-column>
      </el-table>
      <el-form label-width="76px">
        <el-form-item label="分配给客服">
          <el-select v-model="pickedAgentId" placeholder="选择客服" style="width: 100%">
            <el-option v-for="a in agents" :key="a.id" :label="a.name" :value="a.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="联系方式">
          <el-input v-model="batch.contact" placeholder="邮箱 / TG / 微信" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="batch.remark" type="textarea" :rows="2" placeholder="选填" />
        </el-form-item>
      </el-form>
      <el-alert
        v-if="myBalance < pickedTotal"
        type="error"
        :closable="false"
        show-icon
        title="余额不足"
        :description="'还差 ' + (pickedTotal - myBalance).toFixed(2) + ' USDT，请先充值'"
      />
      <template #footer>
        <el-button @click="batch.visible = false">取消</el-button>
        <el-button type="primary" :loading="batch.submitting" :disabled="myBalance < pickedTotal" @click="submitBatch">
          确认购买
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="buy.visible" title="确认购买" width="460px">
      <div v-if="buy.product" class="buy-box">
        <div class="buy-row"><span>域名</span><strong>{{ buy.product.domain }}</strong></div>
        <div class="buy-row"><span>价格</span><strong class="price">{{ Number(buy.product.price).toFixed(2) }} 元</strong></div>
      </div>
      <el-form label-width="76px" style="margin-top: 14px">
        <el-form-item label="分配给客服">
          <el-select v-model="pickedAgentId" placeholder="选择客服，建站后域名直接打开该客服页" style="width: 100%">
            <el-option v-for="a in agents" :key="a.id" :label="a.name" :value="a.id">
              <span>{{ a.name }}</span>
              <span class="agent-url">{{ a.chatUrl }}</span>
            </el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="联系方式">
          <el-input v-model="buy.contact" placeholder="邮箱 / TG / 微信，方便交付" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="buy.remark" type="textarea" :rows="2" placeholder="选填" />
        </el-form-item>
      </el-form>
      <p class="muted" v-if="buy.product && myBalance < Number(buy.product.price)">
        <span class="warn">余额不足，需要 {{ Number(buy.product.price).toFixed(2) }} U，当前 {{ myBalance.toFixed(2) }} U</span>
      </p>
      <p class="muted" v-else>下单后立即扣余额并自动建站，证书签发约需 1-2 分钟。</p>
      <template #footer>
        <el-button @click="buy.visible = false">取消</el-button>
        <el-button type="primary" :loading="buy.submitting" @click="confirmBuy">提交订单</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; flex-wrap: wrap; }
h1 { font-size: 18px; margin: 0 0 6px; }
.sub { margin: 0; color: #6b7c7c; font-size: 13px; }
.stats { display: flex; gap: 22px; }
.bal-tip { display: flex; align-items: center; gap: 8px; }
.bal-tip strong { font-size: 16px; color: #1f2d3d; }
.bal-tip strong.ok { color: #2aa76a; }
.warn { color: #e2483d; }
.agent-url { float: right; color: #8a97a6; font-size: 12px; margin-left: 12px; }
.batch-summary { display: flex; gap: 20px; font-size: 13px; color: #6b7c7c; padding: 4px 0; }
.batch-summary b { color: #1f2d3d; font-size: 15px; }
.batch-summary b.price { color: #e2483d; }
.batch-summary b.bal-ok { color: #2aa76a; }
.stat { display: flex; flex-direction: column; align-items: center; }
.stat .n { font-size: 20px; font-weight: 600; color: #1f2d3d; }
.stat .l { font-size: 12px; color: #8a97a6; }
.toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; flex-wrap: wrap; }
.muted { color: #8a97a6; font-size: 12.5px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px; }
.card { border: 1px solid #eef1f4; border-radius: 12px; padding: 14px; background: #fff; display: flex; flex-direction: column; gap: 6px; transition: box-shadow .15s; }
.card:hover { box-shadow: 0 4px 16px rgba(20,40,60,.08); }
.card-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.domain { font-size: 15px; color: #1f2d3d; word-break: break-all; }
.badge { font-size: 11px; color: #2aa76a; background: #eaf7f0; padding: 1px 6px; border-radius: 6px; white-space: nowrap; }
.title { margin: 0; font-size: 12.5px; color: #6b7c7c; }
.intro { margin: 0; font-size: 12px; color: #8a97a6; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.card-bottom { display: flex; align-items: center; justify-content: space-between; margin-top: auto; padding-top: 8px; }
.price { color: #e2483d; font-weight: 600; font-size: 16px; }
.price small { font-size: 11px; margin-left: 2px; }
.pager { display: flex; justify-content: center; margin-top: 16px; }
.buy-row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 13px; color: #6b7c7c; }
.buy-row strong { color: #1f2d3d; }
</style>
