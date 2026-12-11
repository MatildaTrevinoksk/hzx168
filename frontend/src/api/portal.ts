import { http, unwrap } from '@/api/http'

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

