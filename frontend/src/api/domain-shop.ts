import { http, unwrap } from './http'

export interface DomainProduct {
  id: number
  domain: string
  price: string
  currency: string
  title: string
  intro: string
  tags: string
  status: 'on_sale' | 'reserved' | 'sold' | 'offline'
  site_mode?: string
  resolved_ip?: string
  resolved_at?: string | null
  sort_weight: number
  created_at: string
  updated_at: string
}

export interface DomainOrder {
  id: number
  order_no: string
  product_id: number | null
  domain: string
  price: string
  buyer_id: number | null
  buyer_username: string
  contact: string
  status: 'pending' | 'paid' | 'delivered' | 'cancelled'
  remark: string
  created_at: string
  paid_at: string | null
  delivered_at: string | null
}

export interface Paged<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

// ---- 超管 ----
export async function adminListProducts(params: {
  status?: string
  q?: string
  page?: number
  pageSize?: number
}): Promise<Paged<DomainProduct>> {
  const { data } = await http.get('/admin/domain-shop/products', { params })
  return unwrap<Paged<DomainProduct>>(data)
}

export interface ProductInput {
  domain?: string
  price?: number
  currency?: string
  title?: string
  intro?: string
  tags?: string
  status?: string
  sortWeight?: number
}

export async function adminCreateProduct(body: ProductInput): Promise<DomainProduct> {
  const { data } = await http.post('/admin/domain-shop/products', body)
  return unwrap<DomainProduct>(data)
}

export async function adminUpdateProduct(id: number, body: ProductInput): Promise<DomainProduct> {
  const { data } = await http.put(`/admin/domain-shop/products/${id}`, body)
  return unwrap<DomainProduct>(data)
}

export async function adminDeleteProduct(id: number): Promise<void> {
  const { data } = await http.delete(`/admin/domain-shop/products/${id}`)
  unwrap(data)
}

export async function adminImportProducts(text: string, checkDns = true): Promise<{
  inserted: number
  updated?: number
  skipped: number
  unresolved?: number
  errors: { line: string; reason: string }[]
}> {
  const { data } = await http.post('/admin/domain-shop/products/import', { text, checkDns })
  return unwrap(data)
}

export async function adminListOrders(params: {
  status?: string
  q?: string
  page?: number
  pageSize?: number
}): Promise<Paged<DomainOrder>> {
  const { data } = await http.get('/admin/domain-shop/orders', { params })
  return unwrap<Paged<DomainOrder>>(data)
}

export async function adminUpdateOrder(id: number, status: string): Promise<DomainOrder> {
  const { data } = await http.put(`/admin/domain-shop/orders/${id}`, { status })
  return unwrap<DomainOrder>(data)
}

// ---- 用户 ----
export async function fetchMarketOverview(): Promise<{
  on_sale: number
  sold: number
  total: number
  min_price: string | null
  max_price: string | null
}> {
  const { data } = await http.get('/team/domain-shop/overview')
  return unwrap(data)
}

export interface TeamAgent {
  id: number
  name: string
  chatSlug: string
  chatUrl: string
}

export async function fetchTeamAgents(): Promise<{ items: TeamAgent[] }> {
  const { data } = await http.get('/team/domain-shop/agents')
  return unwrap(data)
}

export async function fetchMarketProducts(params: {
  q?: string
  page?: number
  pageSize?: number
}): Promise<Paged<DomainProduct>> {
  const { data } = await http.get('/team/domain-shop/products', { params })
  return unwrap<Paged<DomainProduct>>(data)
}

export async function placeDomainOrder(body: {
  productId: number
  contact?: string
  remark?: string
  agentId?: number
}): Promise<{ order: DomainOrder; product: DomainProduct }> {
  const { data } = await http.post('/team/domain-shop/orders', body)
  return unwrap(data)
}

export async function placeBatchOrder(body: {
  items: { productId: number }[]
  contact?: string
  remark?: string
  agentId?: number
}): Promise<{
  count: number
  total: number
  balanceAfter: number
  orders: { orderNo: string; domain: string; price: string; siteId: number }[]
}> {
  const { data } = await http.post('/team/domain-shop/orders/batch', body, { timeout: 120000 })
  return unwrap(data)
}

export async function fetchMyOrders(params: {
  page?: number
  pageSize?: number
}): Promise<Paged<DomainOrder>> {
  const { data } = await http.get('/team/domain-shop/orders', { params })
  return unwrap<Paged<DomainOrder>>(data)
}
