<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '@/api/domain-shop'
import type { DomainOrder, DomainProduct } from '@/api/domain-shop'

const tab = ref<'products' | 'orders'>('products')

// ---- 商品 ----
const loading = ref(false)
const items = ref<DomainProduct[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const q = ref('')
const statusFilter = ref('')

const editing = ref<DomainProduct | null>(null)
const dialog = reactive({
  visible: false,
  form: { domain: '', price: 0, title: '', tags: '', intro: '', status: 'on_sale' as string, sortWeight: 0 },
})

const selected = ref<DomainProduct[]>([])

const importDialog = reactive({ visible: false, text: '', checkDns: true })

const batchDialog = reactive({
  visible: false,
  mode: 'fixed' as 'fixed' | 'percent',
  price: 66,
  percent: 20,
  running: false,
})

function onSelectionChange(rows: DomainProduct[]) {
  selected.value = rows
}

function openBatch() {
  if (!selected.value.length) return ElMessage.warning('请先勾选域名')
  batchDialog.visible = true
}

async function runBatch() {
  if (!selected.value.length) return
  batchDialog.running = true
  try {
    const ids = selected.value.map((x) => x.id)
    const payload: any = { ids }
    if (batchDialog.mode === 'fixed') payload.price = batchDialog.price
    else payload.percent = batchDialog.percent
    const { data } = await (await import('@/api/http')).http.post('/admin/domain-shop/products/batch-price', payload)
    const r = (data && data.data) || {}
    ElMessage.success(`已更新 ${r.updated || 0} 个域名，其中 ${r.listed || 0} 个自动上架`)
    batchDialog.visible = false
    await loadProducts()
  } catch (e: any) {
    ElMessage.error(e?.message || '批量改价失败')
  } finally {
    batchDialog.running = false
  }
}

async function batchDeleteProducts() {
  if (!selected.value.length) return ElMessage.warning('请先勾选域名')
  const names = selected.value.map((x) => x.domain)
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${names.length} 个域名？\n\n${names.slice(0, 10).join('、')}${names.length > 10 ? ' 等' : ''}\n\n已有订单的域名会自动跳过。`,
      '批量删除',
      { type: 'warning', confirmButtonText: '确认删除' },
    )
  } catch {
    return
  }
  try {
    const { data } = await (await import('@/api/http')).http.post('/admin/domain-shop/products/batch-delete', {
      ids: selected.value.map((x) => x.id),
    })
    const r = (data && data.data) || {}
    ElMessage.success(`已删除 ${r.deleted || 0} 个，跳过 ${r.skipped || 0} 个`)
    if (r.details && r.details.length) {
      ElMessageBox.alert(
        r.details.slice(0, 10).map((x: any) => `${x.domain || '#' + x.id} — ${x.reason}`).join('\n'),
        '跳过的域名',
      )
    }
    await loadProducts()
  } catch (e: any) {
    ElMessage.error(e?.message || '删除失败')
  }
}

async function refreshResolve() {
  const ids = selected.value.map((x) => x.id)
  try {
    const { data } = await (await import('@/api/http')).http.post('/admin/domain-shop/products/refresh-resolve', { ids })
    const r = (data && data.data) || {}
    ElMessage.success(`校验完成：${r.resolved}/${r.total} 已解析`)
    if (r.details && r.details.length) {
      ElMessageBox.alert(
        r.details.slice(0, 8).map((x: any) => `${x.domain} — ${(x.ips || []).join(',') || x.error || '无解析'}`).join('\n'),
        '未解析到本机的域名',
      )
    }
    await loadProducts()
  } catch (e: any) {
    ElMessage.error(e?.message || '校验失败')
  }
}

const STATUS_LABEL: Record<string, string> = {
  draft: '未定价',
  on_sale: '在售',
  reserved: '已锁定',
  sold: '已售',
  offline: '已下架',
}

async function loadProducts() {
  loading.value = true
  try {
    const r = await api.adminListProducts({
      q: q.value || undefined,
      status: statusFilter.value || undefined,
      page: page.value,
      pageSize,
    })
    items.value = r.items
    total.value = r.total
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    loading.value = false
  }
}

function openCreate() {
  editing.value = null
  dialog.form = { domain: '', price: 0, title: '', tags: '', intro: '', status: 'on_sale', sortWeight: 0 }
  dialog.visible = true
}

function openEdit(row: DomainProduct) {
  editing.value = row
  dialog.form = {
    domain: row.domain,
    price: Number(row.price),
    title: row.title,
    tags: row.tags,
    intro: row.intro,
    status: row.status,
    sortWeight: row.sort_weight,
  }
  dialog.visible = true
}

async function save() {
  if (!dialog.form.domain.trim()) return ElMessage.warning('请填域名')
  if (!(dialog.form.price >= 0)) return ElMessage.warning('请填价格')
  try {
    if (editing.value) {
      await api.adminUpdateProduct(editing.value.id, {
        domain: dialog.form.domain,
        price: dialog.form.price,
        title: dialog.form.title,
        tags: dialog.form.tags,
        intro: dialog.form.intro,
        status: dialog.form.status,
        sortWeight: dialog.form.sortWeight,
      })
      ElMessage.success('已保存')
    } else {
      await api.adminCreateProduct({
        domain: dialog.form.domain,
        price: dialog.form.price,
        title: dialog.form.title,
        tags: dialog.form.tags,
        intro: dialog.form.intro,
        status: dialog.form.status,
      })
      ElMessage.success('已新增')
    }
    dialog.visible = false
    await loadProducts()
  } catch (e: any) {
    ElMessage.error(e?.message || '保存失败')
  }
}

async function remove(row: DomainProduct) {
  try {
    await ElMessageBox.confirm(`确定删除 ${row.domain}？`, '确认', { type: 'warning' })
  } catch {
    return
  }
  try {
    await api.adminDeleteProduct(row.id)
    ElMessage.success('已删除')
    await loadProducts()
  } catch (e: any) {
    ElMessage.error(e?.message || '删除失败')
  }
}

async function doImport() {
  if (!importDialog.text.trim()) return ElMessage.warning('请粘贴内容')
  try {
    const r = await api.adminImportProducts(importDialog.text, importDialog.checkDns)
    ElMessage.success(`导入 ${r.inserted} 条、更新 ${r.updated || 0} 条、跳过 ${r.skipped} 条（未解析 ${r.unresolved || 0} 条）`)
    if (r.errors.length) {
      ElMessageBox.alert(r.errors.slice(0, 10).map((x) => `${x.line} — ${x.reason}`).join('\n'), '部分失败')
    }
    importDialog.visible = false
    importDialog.text = ''
    await loadProducts()
  } catch (e: any) {
    ElMessage.error(e?.message || '导入失败')
  }
}

// ---- 订单 ----
const orderLoading = ref(false)
const orders = ref<DomainOrder[]>([])
const orderTotal = ref(0)
const orderPage = ref(1)
const orderStatus = ref('')
const orderQ = ref('')

const ORDER_LABEL: Record<string, string> = {
  pending: '待付款',
  paid: '已付款',
  delivered: '已交付',
  cancelled: '已取消',
}

async function loadOrders() {
  orderLoading.value = true
  try {
    const r = await api.adminListOrders({
      status: orderStatus.value || undefined,
      q: orderQ.value || undefined,
      page: orderPage.value,
      pageSize,
    })
    orders.value = r.items
    orderTotal.value = r.total
  } catch (e: any) {
    ElMessage.error(e?.message || '加载失败')
  } finally {
    orderLoading.value = false
  }
}

async function setOrderStatus(row: DomainOrder, status: string) {
  try {
    await api.adminUpdateOrder(row.id, status)
    ElMessage.success('已更新')
    await loadOrders()
    await loadProducts()
  } catch (e: any) {
    ElMessage.error(e?.message || '操作失败')
  }
}

onMounted(() => {
  loadProducts()
  loadOrders()
})
</script>

<template>
  <div class="page">
    <el-tabs v-model="tab">
      <el-tab-pane label="域名管理" name="products">
        <div class="toolbar">
          <el-input v-model="q" placeholder="搜索域名/标题/标签" clearable style="width: 240px" @keyup.enter="loadProducts" />
          <el-select v-model="statusFilter" placeholder="全部状态" clearable style="width: 130px">
            <el-option label="未定价" value="draft" />
            <el-option label="在售" value="on_sale" />
            <el-option label="已锁定" value="reserved" />
            <el-option label="已售" value="sold" />
            <el-option label="已下架" value="offline" />
          </el-select>
          <el-button type="primary" @click="loadProducts">查询</el-button>
          <el-button @click="openCreate">新增域名</el-button>
          <el-button @click="importDialog.visible = true">批量导入</el-button>
          <el-button type="warning" plain @click="openBatch">批量改价 ({{ selected.length }})</el-button>
          <el-button plain @click="refreshResolve">校验解析</el-button>
          <el-button type="danger" plain :disabled="!selected.length" @click="batchDeleteProducts">
            批量删除 ({{ selected.length }})
          </el-button>
          <span class="muted">共 {{ total }} 条</span>
        </div>

        <el-table v-loading="loading" :data="items" empty-text="还没有域名，先新增或批量导入" @selection-change="onSelectionChange">
          <el-table-column type="selection" width="46" />
          <el-table-column label="域名" min-width="180" prop="domain" />
          <el-table-column label="价格" width="110">
            <template #default="{ row }">
              <span class="price">{{ Number(row.price).toFixed(2) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-tag :type="row.status === 'on_sale' ? 'success' : row.status === 'sold' ? 'info' : row.status === 'draft' ? 'info' : 'warning'" size="small">
                {{ STATUS_LABEL[row.status] || row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="解析" width="120">
            <template #default="{ row }">
              <el-tag v-if="row.resolved_ip" size="small" type="success">已解析</el-tag>
              <el-tag v-else size="small" type="info">未校验</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="标题" min-width="140" prop="title" />
          <el-table-column label="标签" min-width="140" prop="tags" />
          <el-table-column label="操作" width="200" fixed="right">
            <template #default="{ row }">
              <el-button size="small" @click="openEdit(row)">编辑</el-button>
              <el-button
                size="small"
                @click="api.adminUpdateProduct(row.id, { status: row.status === 'on_sale' ? 'offline' : 'on_sale' }).then(loadProducts)"
              >
                {{ row.status === 'on_sale' ? '下架' : '上架' }}
              </el-button>
              <el-button size="small" type="danger" @click="remove(row)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div class="pager">
          <el-pagination layout="prev, pager, next" :current-page="page" :page-size="pageSize" :total="total" @current-change="(p: number) => { page = p; loadProducts() }" />
        </div>
      </el-tab-pane>

      <el-tab-pane label="订单管理" name="orders">
        <div class="toolbar">
          <el-input v-model="orderQ" placeholder="搜索域名/订单号/买家" clearable style="width: 240px" @keyup.enter="loadOrders" />
          <el-select v-model="orderStatus" placeholder="全部状态" clearable style="width: 130px">
            <el-option label="待付款" value="pending" />
            <el-option label="已付款" value="paid" />
            <el-option label="已交付" value="delivered" />
            <el-option label="已取消" value="cancelled" />
          </el-select>
          <el-button type="primary" @click="loadOrders">查询</el-button>
          <span class="muted">共 {{ orderTotal }} 单</span>
        </div>

        <el-table v-loading="orderLoading" :data="orders" empty-text="暂无订单">
          <el-table-column label="订单号" width="160" prop="order_no" />
          <el-table-column label="域名" min-width="160" prop="domain" />
          <el-table-column label="金额" width="100">
            <template #default="{ row }">{{ Number(row.price).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column label="买家" width="130" prop="buyer_username" />
          <el-table-column label="联系方式" min-width="150">
            <template #default="{ row }">
              <el-link :href="row.contact && row.contact.includes('@') ? 'mailto:' + row.contact : undefined" :underline="false">
                {{ row.contact || '—' }}
              </el-link>
            </template>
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
          <el-table-column label="操作" width="220" fixed="right">
            <template #default="{ row }">
              <el-button v-if="row.status === 'pending'" size="small" type="primary" @click="setOrderStatus(row, 'paid')">确认收款</el-button>
              <el-button v-if="row.status === 'paid'" size="small" type="success" @click="setOrderStatus(row, 'delivered')">标记交付</el-button>
              <el-button v-if="row.status === 'pending' || row.status === 'paid'" size="small" @click="setOrderStatus(row, 'cancelled')">取消</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div class="pager">
          <el-pagination layout="prev, pager, next" :current-page="orderPage" :page-size="pageSize" :total="orderTotal" @current-change="(p: number) => { orderPage = p; loadOrders() }" />
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="dialog.visible" :title="editing ? '编辑域名' : '新增域名'" width="520px">
      <el-form label-width="82px">
        <el-form-item label="域名"><el-input v-model="dialog.form.domain" placeholder="example.com" /></el-form-item>
        <el-form-item label="价格"><el-input-number v-model="dialog.form.price" :min="0" :precision="2" style="width: 100%" /></el-form-item>
        <el-form-item label="标题"><el-input v-model="dialog.form.title" placeholder="一句话卖点" /></el-form-item>
        <el-form-item label="标签"><el-input v-model="dialog.form.tags" placeholder="逗号分隔，如 短域名,好记" /></el-form-item>
        <el-form-item label="介绍"><el-input v-model="dialog.form.intro" type="textarea" :rows="3" /></el-form-item>
        <el-form-item label="状态">
          <el-select v-model="dialog.form.status" style="width: 100%">
            <el-option label="在售" value="on_sale" />
            <el-option label="已下架" value="offline" />
          </el-select>
        </el-form-item>
        <el-form-item label="排序权重"><el-input-number v-model="dialog.form.sortWeight" :min="0" style="width: 100%" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog.visible = false">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="batchDialog.visible" title="批量改价" width="440px">
      <p class="muted">已选 {{ selected.length }} 个域名</p>
      <el-radio-group v-model="batchDialog.mode" style="margin-bottom: 14px">
        <el-radio value="fixed">统一价格</el-radio>
        <el-radio value="percent">按现价调整</el-radio>
      </el-radio-group>
      <el-form label-width="90px">
        <el-form-item v-if="batchDialog.mode === 'fixed'" label="价格">
          <el-input-number v-model="batchDialog.price" :min="0" :precision="2" style="width: 100%" />
        </el-form-item>
        <el-form-item v-else label="调整比例">
          <el-input-number v-model="batchDialog.percent" :min="-90" :max="1000" style="width: 100%" />
          <span class="muted">%（正数加价，负数降价）</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="batchDialog.visible = false">取消</el-button>
        <el-button type="primary" :loading="batchDialog.running" @click="runBatch">应用</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="importDialog.visible" title="批量导入" width="560px">
      <p class="muted">
        每行一个域名，<b>价格可省</b>。带价格的直接上架，不带的记为「未定价」，之后勾选批量改价即可上架。
      </p>
      <pre class="import-demo">8888bw.com
lz00.com
lypengju.com,199,好记短域名</pre>
      <el-checkbox v-model="importDialog.checkDns" style="margin-bottom: 8px">
        导入前校验域名是否已解析到服务器（未解析的跳过）
      </el-checkbox>
      <el-input v-model="importDialog.text" type="textarea" :rows="10" placeholder="8888bw.com&#10;lz00.com&#10;lypengju.com,199,好记短域名" />
      <template #footer>
        <el-button @click="importDialog.visible = false">取消</el-button>
        <el-button type="primary" @click="doImport">导入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page { padding: 4px; }
.toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; flex-wrap: wrap; }
.muted { color: #8a97a6; font-size: 12.5px; }
.import-demo { margin: 8px 0 0; padding: 10px 12px; background: #f7f9fb; border-radius: 8px; font-size: 12px; color: #5b6b7b; line-height: 1.7; }
.price { color: #e2483d; font-weight: 600; }
.pager { display: flex; justify-content: center; margin-top: 14px; }
</style>
