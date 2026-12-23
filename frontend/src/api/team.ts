import type {
  Agent,
  AgentListResult,
  ChatMessage,
  Conversation,
  ConversationDetail,
  MessageType,
  PageResult,
  TeamProfile,
  UploadResult,
  IpBlacklistItem,
  TeamAgentLink,
  TeamDomain,
} from '@/types'
import { http, unwrap } from '@/api/http'
import { compressImage } from '@/utils/image'

export async function fetchProfile(): Promise<TeamProfile> {
  const { data } = await http.get('/team/profile')
  return unwrap<TeamProfile>(data)
}

export async function updateProfile(payload: {
  csNickname?: string
  csAvatar?: string
  splashEnabled?: boolean
  splashAvatar?: string
  splashWatermark?: string
  serviceStart?: string
  serviceEnd?: string
  welcomeText?: string
  welcomeImage?: string
  welcomeAvatar?: string
}): Promise<TeamProfile> {
  const { data } = await http.patch('/team/profile', payload)
  return unwrap<TeamProfile>(data)
}

export async function fetchAgents(): Promise<AgentListResult> {
  const { data } = await http.get('/team/agents')
  return unwrap<AgentListResult>(data)
}

export async function createAgent(payload: {
  username: string
  password: string
  name: string
}): Promise<Agent> {
  const { data } = await http.post('/team/agents', payload)
  return unwrap<Agent>(data)
}

export async function updateAgent(
  id: number,
  payload: { name?: string; enabled?: boolean; csAvatar?: string; splashEnabled?: boolean; splashAvatar?: string; splashWatermark?: string; serviceStart?: string; serviceEnd?: string; welcomeAvatar?: string },
): Promise<Agent> {
  const { data } = await http.patch(`/team/agents/${id}`, payload)
  return unwrap<Agent>(data)
}

export async function resetAgentPassword(id: number, password: string): Promise<void> {
  await http.post(`/team/agents/${id}/reset-password`, { password })
}

export async function deleteAgent(id: number): Promise<void> {
  await http.delete(`/team/agents/${id}`)
}

export async function listConversations(params: {
  keyword?: string
  page?: number
  pageSize?: number
}): Promise<PageResult<Conversation>> {
  const { data } = await http.get('/team/conversations', { params })
  return unwrap<PageResult<Conversation>>(data)
}

export async function getConversation(id: number): Promise<ConversationDetail> {
  const { data } = await http.get(`/team/conversations/${id}`)
  return unwrap<ConversationDetail>(data)
}

export async function listMessages(
  id: number,
  params?: { beforeId?: number; limit?: number },
): Promise<ChatMessage[]> {
  const { data } = await http.get(`/team/conversations/${id}/messages`, { params })
  return unwrap<{ list: ChatMessage[] }>(data).list
}

export async function sendMessage(
  id: number,
  payload: { type: MessageType; content: string },
): Promise<ChatMessage> {
  const { data } = await http.post(`/team/conversations/${id}/messages`, payload)
  return unwrap<ChatMessage>(data)
}

export async function recallMessage(id: number): Promise<ChatMessage> {
  const { data } = await http.post(`/team/messages/${id}/recall`)
  return unwrap<ChatMessage>(data)
}

export async function updateRemark(
  id: number,
  remark: string,
): Promise<{ remark: string; updatedAt: string }> {
  const { data } = await http.patch(`/team/conversations/${id}/remark`, { remark })
  return unwrap<{ remark: string; updatedAt: string }>(data)
}

export async function upload(file: File): Promise<UploadResult> {
  const form = new FormData()
  form.append('file', await compressImage(file))
  const { data } = await http.post('/team/upload', form, { timeout: 120000 })
  return unwrap<UploadResult>(data)
}

export async function listIpBlacklist(): Promise<IpBlacklistItem[]> {
  const { data } = await http.get('/team/ip-blacklist')
  return unwrap<{ list: IpBlacklistItem[] }>(data).list
}

export async function addIpBlacklist(payload: { ip: string; reason?: string }): Promise<IpBlacklistItem> {
  const { data } = await http.post('/team/ip-blacklist', payload)
  return unwrap<IpBlacklistItem>(data)
}

export async function removeIpBlacklist(id: number): Promise<void> {
  await http.delete(`/team/ip-blacklist/${id}`)
}


function readDomainPage(data: { code: number; data: { list: TeamDomain[]; agentLinks?: TeamAgentLink[] | null } }) {
  const payload = unwrap(data)
  return {
    list: payload.list,
    agentLinks: Array.isArray(payload.agentLinks) ? payload.agentLinks : null,
  }
}

export async function fetchTeamDomains(): Promise<{ list: TeamDomain[]; agentLinks: TeamAgentLink[] | null }> {
  const { data } = await http.get('/team/domains')
  return readDomainPage(data)
}

export async function refreshTeamDomains(): Promise<{ list: TeamDomain[]; agentLinks: TeamAgentLink[] | null }> {
  const { data } = await http.post('/team/domains/refresh', undefined, { timeout: 90_000 })
  return readDomainPage(data)
}

export async function fetchDomains(): Promise<TeamDomain[]> {
  return (await fetchTeamDomains()).list
}

export async function assignDomain(payload: {
  domain: string
  agentId: number | null
  useForTeam?: boolean
}): Promise<TeamDomain[]> {
  const { data } = await http.patch('/team/domains', payload)
  return unwrap<{ list: TeamDomain[] }>(data).list
}

/** 下载固定链接对应的 HTML 客服文件（可上传到其他平台使用） */
export async function downloadDomainHtml(domain: string): Promise<void> {
  let res
  try {
    res = await http.get('/team/domains/html', { params: { domain }, responseType: 'blob', timeout: 60000 })
  } catch (error) {
    const data = (error as { response?: { data?: unknown } })?.response?.data
    if (data instanceof Blob) {
      try {
        const parsed = JSON.parse(await data.text()) as { message?: string }
        if (parsed && parsed.message) throw new Error(parsed.message)
      } catch (inner) {
        if (inner instanceof Error && inner.message && !(inner instanceof SyntaxError)) throw inner
      }
    }
    throw error
  }
  const blob = new Blob([res.data], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `客服-${domain}.html`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function closeConversation(id: number): Promise<{ closedAt: string }> {
  const { data } = await http.post(`/team/conversations/${id}/close`)
  return unwrap<{ closedAt: string }>(data)
}

export async function hideConversation(id: number): Promise<void> {
  await http.delete(`/team/conversations/${id}`)
}

/** 全部结束：清空当前登录账号自己的会话列表 */
export async function endAllConversations(): Promise<{ hidden: number }> {
  const { data } = await http.post('/team/conversations/end-all')
  return unwrap<{ hidden: number }>(data)
}

export async function reopenConversation(id: number): Promise<{ closedAt: string | null }> {
  const { data } = await http.post(`/team/conversations/${id}/reopen`)
  return unwrap<{ closedAt: string | null }>(data)
}
