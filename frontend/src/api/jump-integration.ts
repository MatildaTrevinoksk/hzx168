import { http } from './http'

export type JumpHost = {
  id: number
  baseUrl: string
  host: string
  remark: string
  status: string
  wechatState: string
  wechatStatus: string
  wechatDetail: string
  wechatCheckedAt?: string | null
  usable: boolean
  createdAt?: string
  updatedAt?: string
}

export type JumpDocs = {
  apiBase: string
  apiKey: string
  html: string
  php: string
  aiDeployText: string
  note: string
  activeJumpHost: JumpHost | null
  hosts: JumpHost[]
}

export async function fetchJumpDocs() {
  const { data } = await http.get('/admin/jump-integration')
  return data.data as JumpDocs
}

export async function regenerateJumpKey() {
  const { data } = await http.post('/admin/jump-integration/regenerate-key')
  return data.data as JumpDocs
}

export async function addJumpHost(payload: { baseUrl: string; remark?: string }) {
  const { data } = await http.post('/admin/jump-integration/hosts', payload)
  return data.data as JumpHost
}

export async function recheckJumpHost(id: number) {
  const { data } = await http.post(`/admin/jump-integration/hosts/${id}/recheck`)
  return data.data as JumpHost
}

export async function setJumpHostStatus(id: number, enabled: boolean) {
  const { data } = await http.patch(`/admin/jump-integration/hosts/${id}/status`, { enabled })
  return data.data as JumpHost
}

export async function removeJumpHost(id: number) {
  await http.delete(`/admin/jump-integration/hosts/${id}`)
}
