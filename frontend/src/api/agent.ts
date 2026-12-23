import type {
  AgentProfile,
  ChatMessage,
  Conversation,
  ConversationDetail,
  MessageType,
  PageResult,
  UploadResult,
  IpBlacklistItem,
} from '@/types'
import { agentHttp, plainHttp, unwrap } from '@/api/http'
import { compressImage } from '@/utils/image'

export async function login(username: string, password: string): Promise<{ token: string; agent: AgentProfile }> {
  const { data } = await plainHttp.post('/agent/login', { username, password })
  return unwrap<{ token: string; agent: AgentProfile }>(data)
}

export async function fetchMe(): Promise<AgentProfile> {
  const { data } = await agentHttp.get('/agent/me')
  return unwrap<AgentProfile>(data)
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
}): Promise<AgentProfile> {
  const { data } = await agentHttp.patch('/agent/profile', payload)
  return unwrap<AgentProfile>(data)
}

export async function listConversations(params: {
  keyword?: string
  page?: number
  pageSize?: number
}): Promise<PageResult<Conversation>> {
  const { data } = await agentHttp.get('/agent/conversations', { params })
  return unwrap<PageResult<Conversation>>(data)
}

export async function getConversation(id: number): Promise<ConversationDetail> {
  const { data } = await agentHttp.get(`/agent/conversations/${id}`)
  return unwrap<ConversationDetail>(data)
}

export async function listMessages(
  id: number,
  params?: { beforeId?: number; limit?: number },
): Promise<ChatMessage[]> {
  const { data } = await agentHttp.get(`/agent/conversations/${id}/messages`, { params })
  return unwrap<{ list: ChatMessage[] }>(data).list
}

export async function sendMessage(
  id: number,
  payload: { type: MessageType; content: string },
): Promise<ChatMessage> {
  const { data } = await agentHttp.post(`/agent/conversations/${id}/messages`, payload)
  return unwrap<ChatMessage>(data)
}

export async function recallMessage(id: number): Promise<ChatMessage> {
  const { data } = await agentHttp.post(`/agent/messages/${id}/recall`)
  return unwrap<ChatMessage>(data)
}

export async function updateRemark(
  id: number,
  remark: string,
): Promise<{ remark: string; updatedAt: string }> {
  const { data } = await agentHttp.patch(`/agent/conversations/${id}/remark`, { remark })
  return unwrap<{ remark: string; updatedAt: string }>(data)
}

export async function upload(file: File): Promise<UploadResult> {
  const form = new FormData()
  form.append('file', await compressImage(file))
  const { data } = await agentHttp.post('/agent/upload', form, { timeout: 120000 })
  return unwrap<UploadResult>(data)
}

export async function listIpBlacklist(): Promise<IpBlacklistItem[]> {
  const { data } = await agentHttp.get('/agent/ip-blacklist')
  return unwrap<{ list: IpBlacklistItem[] }>(data).list
}

export async function addIpBlacklist(payload: { ip: string; reason?: string }): Promise<IpBlacklistItem> {
  const { data } = await agentHttp.post('/agent/ip-blacklist', payload)
  return unwrap<IpBlacklistItem>(data)
}

export async function removeIpBlacklist(id: number): Promise<void> {
  await agentHttp.delete(`/agent/ip-blacklist/${id}`)
}


export async function closeConversation(id: number): Promise<{ closedAt: string }> {
  const { data } = await agentHttp.post(`/agent/conversations/${id}/close`)
  return unwrap<{ closedAt: string }>(data)
}

export async function hideConversation(id: number): Promise<void> {
  await agentHttp.delete(`/agent/conversations/${id}`)
}

/** 全部结束：清空当前登录客服自己的会话列表 */
export async function endAllConversations(): Promise<{ hidden: number }> {
  const { data } = await agentHttp.post('/agent/conversations/end-all')
  return unwrap<{ hidden: number }>(data)
}

export async function reopenConversation(id: number): Promise<{ closedAt: string | null }> {
  const { data } = await agentHttp.post(`/agent/conversations/${id}/reopen`)
  return unwrap<{ closedAt: string | null }>(data)
}
