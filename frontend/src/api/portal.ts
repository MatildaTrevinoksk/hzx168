import { http, unwrap } from '@/api/http'

export interface PortalTeamRow {
  id: number
  username: string
  nickname: string
  status: string
  chatSlug: string
  portalEnabled: boolean
  entryCount: number
  grantUpdatedAt?: string | null
}

export interface PortalTarget {
  slug: string
  name: string
  type: 'team' | 'agent'
  status?: string
}

export interface PortalEntry {
  id: number
  title: string
  slug: string
  targetSlug: string
  url: string
  status: 'enabled' | 'disabled'
  note: string
  jumpUrl: string
  createdAt: string
  updatedAt?: string
}

/* ---------- 超管 ---------- */

export async function fetchPortalTeams(keyword = ''): Promise<PortalTeamRow[]> {
  const { data } = await http.get('/admin/portal/teams', { params: keyword ? { keyword } : {} })
  return unwrap<{ list: PortalTeamRow[] }>(data).list
}

export async function setPortalGrant(
  teamId: number,
  enabled: boolean,
): Promise<{ teamId: number; enabled: boolean }> {
  const { data } = await http.put(`/admin/portal/teams/${teamId}`, { enabled })
  return unwrap(data)
}

/* ---------- 团队 ---------- */

export async function fetchPortalOverview(): Promise<{ enabled: boolean; targets: PortalTarget[] }> {
  const { data } = await http.get('/team/portal/overview')
  return unwrap(data)
}

export async function fetchPortalEntries(): Promise<{ enabled: boolean; list: PortalEntry[] }> {
  const { data } = await http.get('/team/portal/entries')
  return unwrap(data)
}

export async function createPortalEntry(payload: {
  title?: string
  targetSlug: string
  note?: string
  jumpUrl?: string
}): Promise<PortalEntry> {
  const { data } = await http.post('/team/portal/entries', payload)
  return unwrap(data)
}

export async function updatePortalEntry(
  id: number,
  payload: { title?: string; status?: 'enabled' | 'disabled'; note?: string; jumpUrl?: string },
): Promise<PortalEntry> {
  const { data } = await http.patch(`/team/portal/entries/${id}`, payload)
  return unwrap(data)
}

export async function deletePortalEntries(ids: number[]): Promise<{ deleted: number }> {
  const { data } = await http.delete('/team/portal/entries', { data: { ids } })
  return unwrap(data)
}

export async function deletePortalEntry(id: number): Promise<void> {
  await http.delete(`/team/portal/entries/${id}`)
}
