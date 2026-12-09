import { http, unwrap } from './http'

export interface WalletBalance {
  usdt: number
  cny: number
}

export interface BalanceLog {
  id: number
  kind: string
  currency: string
  amount: string
  balance_after: string
  ref_type: string
  ref_id: number | null
  remark: string
  created_at: string
}

export interface UsdtOrder {
  id: number
  order_no: string
  user_id: number
  amount: string
  received: string
  address: string
  network: string
  txid: string
  from_addr: string
  status: 'pending' | 'paid' | 'expired' | 'failed'
  expires_at: string | null
  created_at: string
  paid_at: string | null
}

export interface TeamAgent {
  id: number
  name: string
  chatSlug: string
  chatUrl: string
}

export interface SiteItem {
  id: number
  user_id: number
  domain: string
  product_id: number | null
  order_id: number | null
  mode: 'embed' | 'standalone'
  embed_url: string
  chat_slug: string
  site_dir: string
  nginx_conf: string
  ssl_status: string
  status: string
  status_label?: string
  wechat_blocked?: boolean
  wechat_continue?: boolean
  wechat_intercepted?: boolean
  wechat_kind?: 'stop' | 'continue' | null
  wechat_tag?: string | null
  wechat_check_copy?: string
  blocked_reason?: string
  error: string
  created_at: string
  updated_at: string
}

export async function fetchWalletBalance(): Promise<WalletBalance> {
  const { data } = await http.get('/team/wallet/balance')
  return unwrap<{ balance: WalletBalance }>(data).balance
}

export async function fetchBalanceLogs(params: {
  page?: number
  pageSize?: number
}): Promise<{ items: BalanceLog[]; total: number }> {
  const { data } = await http.get('/team/wallet/balance/logs', { params })
  return unwrap(data)
}

export async function fetchUsdtSettings(): Promise<{
  address: string
  network: string
  currency: string
  verified: string
}> {
  const { data } = await http.get('/team/wallet/usdt/settings')
  return unwrap(data)
}

export async function createUsdtRecharge(amount: number): Promise<UsdtOrder> {
  const { data } = await http.post('/team/wallet/usdt/recharge', { amount })
  return unwrap<UsdtOrder>(data)
}

export async function fetchUsdtOrders(params: {
  page?: number
  pageSize?: number
}): Promise<{ items: UsdtOrder[]; total: number }> {
  const { data } = await http.get('/team/wallet/usdt/orders', { params })
  return unwrap(data)
}

export async function claimUsdtOrder(orderId: number, txid: string): Promise<any> {
  const { data } = await http.post('/team/wallet/usdt/claim', { orderId, txid })
  return unwrap(data)
}

export async function bindSiteAgent(siteId: number, agentId: number): Promise<{ site: SiteItem; agentName: string }> {
  const { data } = await http.post(`/team/sites/${siteId}/bind`, { agentId })
  return unwrap(data)
}

export async function buildSite(siteId: number): Promise<{ ok: boolean; ssl?: boolean; error?: string }> {
  const { data } = await http.post(`/team/sites/${siteId}/build`, {}, { timeout: 240000 })
  return unwrap(data)
}

export async function batchDeleteSites(ids: number[]): Promise<{ deleted: number; skipped: number; details: any[] }> {
  const { data } = await http.post('/team/sites/batch-delete', { ids }, { timeout: 120000 })
  return unwrap(data)
}

export async function fetchMySites(): Promise<{ items: SiteItem[] }> {
  const { data } = await http.get('/team/sites')
  return unwrap(data)
}

export interface SiteWechatAlert {
  id: number
  domain: string
  kind?: 'safe' | 'continue' | 'blocked' | 'stop' | string
  wechat_tag?: string | null
  wechat_check_copy?: string
  status?: string
  status_text?: string
  statusText?: string
  description?: string
  blocked_reason?: string
  deletable?: boolean
}

export async function checkMySitesWechat(): Promise<{
  checked: number
  blocked: number
  stop?: number
  continue?: number
  safe: number
  unknown?: number
  abandoned: number
  alreadyBlocked?: number
  errors?: number
  message?: string
  items?: SiteItem[]
  alerts?: SiteWechatAlert[]
}> {
  const { data } = await http.post('/team/sites/check-wechat', {}, { timeout: 15 * 60 * 1000 })
  return unwrap(data)
}

export async function deleteSite(id: number): Promise<void> {
  const { data } = await http.delete(`/team/sites/${id}`)
  unwrap(data)
}

export async function rebuildSite(id: number): Promise<any> {
  const { data } = await http.post(`/team/sites/${id}/rebuild`)
  return unwrap(data)
}
