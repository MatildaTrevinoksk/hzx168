
import { http, unwrap } from '@/api/http'

export interface DomainPoolSettings {
  tokenConfigured: boolean
  token: string
  tokenHint: string
  tokenUnreadable?: boolean
  visitorIp: string
  visitorIpSource: 'setting' | 'env' | 'default'
  dnsUpdated?: number
  dnsFailed?: { apex: string; message: string }[]
}

export interface CloudflareZone {
  id: string
  name: string
  status: string
  imported: boolean
  usable: boolean
  poolStatus: string
}

export interface DomainPoolItem {
  id: number
  apex: string
  zoneId: string
  checkHost: string
  checkUrl: string
  probeLabel: string
  middleLabel: string
  status: string
  usable: boolean
  wechatState: string
  wechatStatus: string
  wechatDetail: string
  wechatCopy: string
  wechatCheckedAt: string | null
  attemptCount: number
  dnsStatus: string
  dnsDetail: string
  dnsTargetIp: string
  rejectReason: string
  admittedLevel?: string
  certMiddle?: string
  httpsReady?: boolean
  httpsStatus?: string
  httpsError?: string
  boundTeamId: number | null
  boundAgentId: number | null
  boundTeamUsername: string
  boundAgentName: string
  useForTeam: boolean
  expiresAt?: string | null
  expiryCheckedAt?: string | null
  createdAt: string
  updatedAt: string
}

export interface ImportResult {
  ok: boolean
  apex: string
  message?: string
  item?: DomainPoolItem
}

const slow = { timeout: 90000 }

export async function fetchSettings(): Promise<DomainPoolSettings> {
  const { data } = await http.get('/admin/domain-pool/settings')
  return unwrap(data)
}

export async function saveSettings(payload: {
  token?: string
  clearToken?: boolean
  visitorIp?: string
}): Promise<DomainPoolSettings> {
  const { data } = await http.put('/admin/domain-pool/settings', payload, slow)
  return unwrap(data)
}

export async function fetchZones(): Promise<CloudflareZone[]> {
  const { data } = await http.get('/admin/domain-pool/zones', { timeout: 30000 })
  return unwrap<{ list: CloudflareZone[] }>(data).list
}

export async function fetchPool(): Promise<DomainPoolItem[]> {
  const { data } = await http.get('/admin/domain-pool')
  return unwrap<{ list: DomainPoolItem[] }>(data).list
}

export async function importZones(zones: { id: string; name: string }[]): Promise<ImportResult[]> {
  const { data } = await http.post('/admin/domain-pool/import', { zones }, slow)
  return unwrap<{ results: ImportResult[] }>(data).results
}

export async function recheck(id: number): Promise<ImportResult> {
  const { data } = await http.post(`/admin/domain-pool/${id}/recheck`, {}, slow)
  return unwrap(data)
}

export async function removeDomains(ids: number[]): Promise<{ id: number; apex?: string; ok: boolean; message?: string }[]> {
  const { data } = await http.post('/admin/domain-pool/remove', { ids }, slow)
  return unwrap<{ results: { id: number; apex?: string; ok: boolean; message?: string }[] }>(data).results
}


export async function removeContinueDomains(): Promise<{ removedCount: number; results: { id: number; apex?: string; ok: boolean; message?: string }[] }> {
  const { data } = await http.post('/admin/domain-pool/remove-continue', {}, slow)
  return unwrap(data)
}

export async function syncExpiryDates(onlyMissing = false): Promise<{ total: number; updated: number }> {
  const { data } = await http.post('/admin/domain-pool/sync-expiry', { onlyMissing }, slow)
  return unwrap(data)
}

export async function cleanupExpiredDomains(): Promise<{ removedCount: number }> {
  const { data } = await http.post('/admin/domain-pool/cleanup-expired', {}, slow)
  return unwrap(data)
}
