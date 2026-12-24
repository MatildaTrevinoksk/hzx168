import type { PageResult, PublicUser } from '@/types'
import { http, unwrap } from '@/api/http'

export async function fetchUsers(params: {
  keyword?: string
  page?: number
  pageSize?: number
}): Promise<PageResult<PublicUser>> {
  const { data } = await http.get('/admin/users', { params })
  return unwrap<PageResult<PublicUser>>(data)
}

export async function updateUserStatus(id: number, enabled: boolean): Promise<PublicUser> {
  const { data } = await http.patch(`/admin/users/${id}/status`, { enabled })
  return unwrap<PublicUser>(data)
}

export async function updateUserRemark(id: number, remark: string): Promise<PublicUser> {
  const { data } = await http.patch(`/admin/users/${id}/remark`, { remark })
  return unwrap<PublicUser>(data)
}


export async function updateSeatQuota(id: number, seatQuota: number): Promise<PublicUser> {
  const { data } = await http.patch(`/admin/users/${id}/seat-quota`, { seatQuota })
  return unwrap<PublicUser>(data)
}

export async function deleteUser(id: number): Promise<{ id: number; username: string }> {
  const { data } = await http.delete(`/admin/users/${id}`)
  return unwrap<{ id: number; username: string }>(data)
}

export async function resetUserPassword(
  id: number,
  payload: { password?: string; generate?: boolean },
): Promise<{ id: number; username: string; password: string }> {
  const { data } = await http.post('/admin/users/' + id + '/reset-password', payload)
  return unwrap<{ id: number; username: string; password: string }>(data)
}
