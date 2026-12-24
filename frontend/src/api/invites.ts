import type { InviteCode, PageResult } from '@/types'
import { http, unwrap } from '@/api/http'

export async function fetchInvites(params: {
  page?: number
  pageSize?: number
}): Promise<PageResult<InviteCode>> {
  const { data } = await http.get('/admin/invite-codes', { params })
  return unwrap<PageResult<InviteCode>>(data)
}

export async function createInvite(payload: {
  maxUses: number
  remark: string
  expiresAt?: string | null
}): Promise<InviteCode> {
  const { data } = await http.post('/admin/invite-codes', payload)
  return unwrap<InviteCode>(data)
}

export async function updateInviteStatus(id: number, enabled: boolean): Promise<{ id: number; status: string }> {
  const { data } = await http.patch(`/admin/invite-codes/${id}/status`, { enabled })
  return unwrap<{ id: number; status: string }>(data)
}

export async function deleteInvite(id: number): Promise<{ id: number; code: string }> {
  const { data } = await http.delete('/admin/invite-codes/' + id)
  return unwrap<{ id: number; code: string }>(data)
}
