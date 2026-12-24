import { http, unwrap } from './http'
import type { PublicUser } from '@/types'

export interface PlanSummary {
  planCode: 'free' | 'pro'
  rawPlanCode: string
  planName: string
  planActive: boolean
  planPermanent: boolean
  planExpiresAt: string | null
  expired: boolean
  priceUsdt: number
  durationDays: number
}

export interface PlanTier {
  code: 'free' | 'pro'
  name: string
  priceUsdt: number
  periodLabel: string
  durationDays?: number
  description: string
  features: string[]
  availableFeatures: string[]
  lockedFeatures: string[]
}

export interface PlanOrder {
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
  order_type: string
  plan_code: string
  plan_months: number
  expires_at: string | null
  created_at: string
  paid_at: string | null
}

export interface BalanceLogItem {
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

export interface PlanOverview {
  current: PlanSummary
  plans: PlanTier[]
  balance: {
    usdt: number
    cny: number
  }
  balanceLogs: BalanceLogItem[]
  telegram: {
    botUsername: string
    botUrl: string
    bound: boolean
    tgUsername: string
  }
  usdt: {
    address: string
    network: string
    currency: string
  }
  activeOrder: PlanOrder | null
  orders: PlanOrder[]
  monitor: {
    running: boolean
    lastSuccessAt: string | null
    lastCheckAt: string | null
    intervalSec: number
  }
}

export async function fetchPlanOverview(): Promise<PlanOverview> {
  const { data } = await http.get('/team/plan')
  return unwrap<PlanOverview>(data)
}

export async function buyPlanWithBalance(months = 1): Promise<{
  current: PlanSummary
  user: PublicUser
  balance: { usdt: number; cny: number }
}> {
  const { data } = await http.post('/team/plan/buy-with-balance', { months })
  return unwrap(data)
}

export async function createPlanOrder(months = 1, forceNew = false): Promise<PlanOrder> {
  const { data } = await http.post('/team/plan/order', { months, forceNew })
  return unwrap<PlanOrder>(data)
}

export async function cancelPlanOrder(orderId: number): Promise<PlanOrder> {
  const { data } = await http.post(`/team/plan/order/${orderId}/cancel`)
  return unwrap<PlanOrder>(data)
}

export async function checkPlanPayment(): Promise<{
  matched: number
  throttled: boolean
  current: PlanSummary
  user: PublicUser
  activeOrder: PlanOrder | null
  orders: PlanOrder[]
}> {
  const { data } = await http.post('/team/plan/check')
  return unwrap(data)
}

export async function claimPlanOrder(orderId: number, txid: string): Promise<{
  already: boolean
  order: PlanOrder
  current: PlanSummary
  user: PublicUser
}> {
  const { data } = await http.post('/team/plan/claim', { orderId, txid })
  return unwrap(data)
}
