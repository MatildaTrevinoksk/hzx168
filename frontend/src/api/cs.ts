import type { ChannelProfile, ChatMessage, MessageType, UploadResult, VisitorSession } from '@/types'
import { plainHttp, unwrap, withVisitorToken } from '@/api/http'
import { detectVisitorDevice } from '@/utils/device'
import { collectEntryPayload } from '@/utils/entry'
import { compressImage } from '@/utils/image'

export interface ReservedContact {
  name: string
  phone: string
  remark: string
  reservedAt: string
  token?: string
}

function parseReserved(raw: Record<string, unknown> | null | undefined): ReservedContact | null {
  if (!raw) return null
  const text = (key: string) => (typeof raw[key] === 'string' ? String(raw[key]).trim() : '')
  let phone = text('phone') || text('reservedPhone')
  let name = text('name') || text('reservedName')
  const remark = text('remark')
  const reservedAt = text('reservedAt')
  const token = text('token')
  if ((!phone || !name) && remark) {
    const match = remark.match(/^(1[3-9]\d{9})\s+(.+)$/)
    if (match) {
      phone = phone || match[1]
      name = name || match[2].trim()
    }
  }
  if (!reservedAt && !phone && !name && !remark) return null
  return {
    name,
    phone,
    remark: remark || [phone, name].filter(Boolean).join(' '),
    reservedAt,
    token: token || undefined,
  }
}

export async function fetchChannel(slug: string): Promise<ChannelProfile> {
  const { data } = await plainHttp.get(`/cs/${encodeURIComponent(slug)}`)
  return unwrap<ChannelProfile>(data)
}

export async function fetchHostChannel(): Promise<ChannelProfile> {
  const { data } = await plainHttp.get('/cs/by-host')
  return unwrap<ChannelProfile>(data)
}

export async function openSession(slug: string, visitorToken?: string): Promise<VisitorSession> {
  const device = await detectVisitorDevice()
  const body: {
    visitorToken?: string
    userAgent?: string
    model?: string
    platform?: string
    platformVersion?: string
    entryUrl?: string
    pageUrl?: string
    outerUrl?: string
    referrer?: string
  } = { ...collectEntryPayload() }
  if (visitorToken) body.visitorToken = visitorToken
  if (device.userAgent) body.userAgent = device.userAgent
  if (device.model) body.model = device.model
  if (device.platform) body.platform = device.platform
  if (device.platformVersion) body.platformVersion = device.platformVersion
  const { data } = await plainHttp.post(`/cs/${encodeURIComponent(slug)}/session`, body)
  return unwrap<VisitorSession>(data)
}

export async function listMessages(
  slug: string,
  token: string,
  params?: { beforeId?: number; limit?: number },
): Promise<ChatMessage[]> {
  const { data } = await withVisitorToken(token).get(`/cs/${encodeURIComponent(slug)}/messages`, { params })
  return unwrap<{ list: ChatMessage[] }>(data).list
}

export async function sendMessage(
  slug: string,
  token: string,
  payload: { type: MessageType; content: string },
): Promise<ChatMessage> {
  const { data } = await withVisitorToken(token).post(`/cs/${encodeURIComponent(slug)}/messages`, payload)
  return unwrap<ChatMessage>(data)
}

export async function markRead(slug: string, token: string, upToId: number): Promise<{ ids: number[] }> {
  const { data } = await withVisitorToken(token).post(`/cs/${encodeURIComponent(slug)}/read`, { upToId })
  return unwrap<{ ids: number[] }>(data)
}

export async function upload(slug: string, token: string, file: File): Promise<UploadResult> {
  const form = new FormData()
  form.append('file', await compressImage(file))
  const { data } = await withVisitorToken(token).post(`/cs/${encodeURIComponent(slug)}/upload`, form, {
    timeout: 120000,
  })
  return unwrap<UploadResult>(data)
}

export async function fetchReserve(slug: string, visitorToken?: string): Promise<ReservedContact | null> {
  if (!slug) return null
  try {
    const client = visitorToken ? withVisitorToken(visitorToken) : plainHttp
    const { data } = await client.get(`/cs/${encodeURIComponent(slug)}/reserve`, {
      params: visitorToken ? { visitorToken } : undefined,
    })
    return parseReserved(unwrap<Record<string, unknown>>(data))
  } catch {
    return null
  }
}

export async function submitReserve(
  slug: string,
  payload: { name: string; phone: string; visitorToken?: string },
): Promise<ReservedContact> {
  const body: {
    name: string
    phone: string
    visitorToken?: string
    entryUrl?: string
    pageUrl?: string
    outerUrl?: string
    referrer?: string
  } = {
    name: payload.name,
    phone: payload.phone,
    ...collectEntryPayload(),
  }
  if (payload.visitorToken) body.visitorToken = payload.visitorToken
  const { data } = await plainHttp.post(`/cs/${encodeURIComponent(slug)}/reserve`, body)
  const row = parseReserved(unwrap<Record<string, unknown>>(data))
  if (!row) throw new Error('预留失败，请稍后重试')
  return row
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]

// 线上 GET /api/cs/webrtc-config → {code:0,data:{iceServers:[google stun, qq stun, turn(含 username/credential)]}}；原样透传，不过滤凭据
// 带客服/访客 Bearer 即可；失败时回退公共 STUN
export async function fetchWebRtcConfig(token: string): Promise<{ iceServers: RTCIceServer[] }> {
  try {
    const { data } = await withVisitorToken(token).get('/cs/webrtc-config')
    const raw = unwrap<{ iceServers?: RTCIceServer[] } | RTCIceServer[] | null>(data) as
      | { iceServers?: RTCIceServer[] }
      | RTCIceServer[]
      | null
    const list = Array.isArray(raw) ? raw : raw?.iceServers
    const valid = Array.isArray(list) ? list.filter((item) => item && item.urls) : []
    return { iceServers: valid.length ? valid : DEFAULT_ICE_SERVERS }
  } catch {
    return { iceServers: DEFAULT_ICE_SERVERS }
  }
}
