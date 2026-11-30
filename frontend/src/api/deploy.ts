import type {
  AdminDeployPlatform,
  DeployLink,
  DeployTarget,
  HostedAccount,
  OwnerType,
  PlatformGrantPayload,
  QrHostSession,
  TeamDeployPlatform,
} from '@/types'
import { http, unwrap } from '@/api/http'

export async function fetchAdminPlatforms(): Promise<AdminDeployPlatform[]> {
  const { data } = await http.get('/admin/deploy-platforms')
  return unwrap<{ list: AdminDeployPlatform[] }>(data).list
}

export async function updateAdminPlatform(
  code: string,
  payload: { name?: string; status?: string; appSecret?: string },
): Promise<AdminDeployPlatform> {
  const { data } = await http.put(`/admin/deploy-platforms/${code}`, payload)
  return unwrap(data)
}

export async function fetchUserPlatformGrants(id: number): Promise<PlatformGrantPayload> {
  const { data } = await http.get(`/admin/users/${id}/platform-grants`)
  return unwrap<PlatformGrantPayload>(data)
}

export async function updateUserPlatformGrants(
  id: number,
  platforms: string[],
): Promise<PlatformGrantPayload> {
  const { data } = await http.put(`/admin/users/${id}/platform-grants`, { platforms })
  return unwrap<PlatformGrantPayload>(data)
}

export async function fetchTeamPlatforms(): Promise<TeamDeployPlatform[]> {
  const { data } = await http.get('/team/deploy-platforms')
  return unwrap<{ list: TeamDeployPlatform[] }>(data).list
}

export async function fetchHostedAccounts(): Promise<HostedAccount[]> {
  const { data } = await http.get('/team/hosted-accounts')
  return unwrap<{ list: HostedAccount[] }>(data).list
}

export async function createQrSession(platform: string): Promise<QrHostSession> {
  const { data } = await http.post('/team/hosted-accounts/qr-sessions', { platform })
  return unwrap<QrHostSession>(data)
}

export async function fetchQrSession(id: number): Promise<QrHostSession> {
  const { data } = await http.get(`/team/hosted-accounts/qr-sessions/${id}`)
  return unwrap<QrHostSession>(data)
}

export async function cancelQrSession(id: number): Promise<QrHostSession> {
  const { data } = await http.delete(`/team/hosted-accounts/qr-sessions/${id}`)
  return unwrap<QrHostSession>(data)
}

export async function updateHostedAccount(
  id: number,
  payload: { displayName?: string; status?: 'enabled' | 'disabled' },
): Promise<HostedAccount> {
  const { data } = await http.patch(`/team/hosted-accounts/${id}`, payload)
  return unwrap<HostedAccount>(data)
}

export async function unbindHostedAccount(id: number): Promise<void> {
  await http.delete(`/team/hosted-accounts/${id}`)
}

export async function fetchDeployTargets(): Promise<DeployTarget[]> {
  const { data } = await http.get('/team/deploy-targets')
  return unwrap<{ list: DeployTarget[] }>(data).list
}

export async function fetchDeployLinks(): Promise<DeployLink[]> {
  const { data } = await http.get('/team/deploy-links')
  return unwrap<{ list: DeployLink[] }>(data).list
}

export async function createDeployLink(payload: {
  hostedAccountId: number
  ownerType: OwnerType
  ownerId: number
  title?: string
}): Promise<DeployLink> {
  const { data } = await http.post('/team/deploy-links', payload)
  return unwrap<DeployLink>(data)
}

export async function updateDeployLink(
  id: number,
  payload: {
    title?: string
    status?: 'published' | 'disabled'
    hostedAccountId?: number
    ownerType?: OwnerType
    ownerId?: number
  },
): Promise<DeployLink> {
  const { data } = await http.patch(`/team/deploy-links/${id}`, payload)
  return unwrap<DeployLink>(data)
}

export async function republishDeployLink(
  id: number,
  mode: 'reuse' | 'new' = 'reuse',
): Promise<{ mode: string }> {
  const { data } = await http.post(`/team/deploy-links/${id}/republish`, { mode })
  return unwrap(data)
}

export interface DomainVerdict {
  ok: boolean | null
  reason: string
  registrar?: string
  ips?: string[]
}

export interface OnePriceDomain {
  id: string
  domain: string
  url: string
  weight: string
  info: string
  seller: string
  expireAt: string
  price: number
  daysLeft?: number
  registrar?: DomainVerdict
  wechat?: DomainVerdict
  dns?: DomainVerdict
}

export interface DomainCheckResult {
  wechat?: { ok: boolean | null; reason: string }
  registrar?: { ok: boolean | null; registrar?: string; reason: string }
  dns?: { ok: boolean | null; ips?: string[]; reason: string }
}

export interface JuyuBalance {
  total: number | null
  frozen: number | null
  available: number | null
  pending: number | null
  points: number | null
  currency: string
  uid: string
  fetchedAt: string
}

export interface JuyuRecharge {
  userCenter: string
  hint: string
  telegram: string
  service: string
}

export async function fetchJuyuBalance(): Promise<{ balance: JuyuBalance; recharge: JuyuRecharge }> {
  const { data } = await http.get('/team/domains/balance', { timeout: 120000 })
  return unwrap(data)
}

export async function checkDomains(domains: string[]): Promise<Record<string, DomainCheckResult>> {
  const { data } = await http.post('/team/domains/check', { domains }, { timeout: 120000 })
  const payload = unwrap<{ result: Record<string, DomainCheckResult> }>(data)
  return payload.result || {}
}

export async function searchOnePriceDomains(params: {
  page?: number
  keyword?: string
}): Promise<{ items: OnePriceDomain[]; total: number; page: number }> {
  const { data } = await http.get('/team/domains/one-price', {
    params: { page: params.page || 1, keyword: params.keyword || '' },
    timeout: 60000,
  })
  return unwrap(data)
}

export async function bindNetlifySite(
  id: number,
  site: string,
): Promise<{ siteId: string; url: string }> {
  const { data } = await http.post(`/team/deploy-links/${id}/bind-site`, { site })
  return unwrap(data)
}

export async function deleteDeployLink(id: number): Promise<void> {
  await http.delete(`/team/deploy-links/${id}`)
}
