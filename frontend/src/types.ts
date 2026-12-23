export type AccountStatus = 'enabled' | 'disabled'
export type UserRole = 'user' | 'super_admin'
export type OwnerType = 'team' | 'agent'
export type MessageType = 'text' | 'image' | 'image_text' | 'video' | 'emoji' | 'file'
export type SenderType = 'visitor' | 'team' | 'agent'

export interface PublicUser {
  id: number
  username: string
  role: UserRole
  status: AccountStatus
  remark: string
  createdAt: string
  updatedAt?: string
  seatQuota?: number
  csNickname?: string
  csAvatar?: string
  csAvatarThumb?: string
  csAvatarOriginal?: string
  chatSlug?: string
  splashEnabled?: boolean
  splashAvatar?: string
  splashAvatarThumb?: string
  splashAvatarOriginal?: string
  splashWatermark?: string
  serviceStart?: string
  serviceEnd?: string
  serviceTimezone?: string
  online?: boolean
  welcomeText?: string
  welcomeImage?: string
  welcomeAvatar?: string
  welcomeAvatarThumb?: string
  welcomeAvatarOriginal?: string
  /** 历史授权记录，访问控制已不再使用 */
  platformGrants?: string[]
  balanceUsdt?: number
  balanceCny?: number
}

export interface AuthPayload {
  role?: UserRole | 'agent'
  token: string
  user?: PublicUser
  agent?: AgentProfile
}

export interface PageResult<T> {
  list: T[]
  total: number
  page: number
  pageSize: number
}

export interface InviteCode {
  id: number
  code: string
  createdBy: number
  maxUses: number
  usedCount: number
  status: AccountStatus
  remark: string
  expiresAt: string | null
  createdAt: string
}

export interface PublicProfile {
  ownerType: OwnerType
  ownerId: number
  name: string
  nickname: string
  avatar: string
  avatarThumb?: string
  avatarOriginal?: string
  chatSlug: string
  chatUrl: string
  /** 话务页随机码与完整登录地址（后端生成） */
  operatorCode?: string
  operatorUrl?: string
  embedCode: string
}

export type TeamProfile = PublicUser & PublicProfile & {
  seatQuota: number
  enabledAgentCount: number
}

export interface Agent {
  id: number
  teamId: number
  username: string
  name: string
  csNickname: string
  csAvatar: string
  csAvatarThumb?: string
  csAvatarOriginal?: string
  status: AccountStatus
  chatSlug: string
  chatUrl: string
  /** 话务页随机码与完整登录地址（后端生成） */
  operatorCode?: string
  operatorUrl?: string
  embedCode: string
  chatDomain?: string
  lastLoginAt?: string | null
  lastLoginIp?: string
  lastLoginProvince?: string
  lastLoginCity?: string
  splashEnabled?: boolean
  splashAvatar?: string
  splashAvatarThumb?: string
  splashAvatarOriginal?: string
  splashWatermark?: string
  serviceStart?: string
  serviceEnd?: string
  serviceTimezone?: string
  online?: boolean
  loggedIn?: boolean
  welcomeText?: string
  welcomeImage?: string
  welcomeAvatar?: string
  welcomeAvatarThumb?: string
  welcomeAvatarOriginal?: string
  createdAt: string
  updatedAt?: string
}

export interface AgentProfile extends Agent, PublicProfile {}

export interface AgentListResult {
  list: Agent[]
  seatQuota: number
  enabledAgentCount: number
}

export interface LastMessage {
  id: number
  type: MessageType
  content: string
  original?: string
  recalled: boolean
  createdAt: string
  fileName?: string
  fileSize?: number
  text?: string
}

export interface ChatMessage {
  id: number
  conversationId: number
  senderType: SenderType
  senderId: number
  type: MessageType
  content: string
  thumb?: string
  original?: string
  createdAt: string
  recalled?: boolean
  recalledAt?: string | null
  visitorReadAt?: string | null
  fileName?: string
  fileSize?: number
  text?: string
}

export interface Conversation {
  id: number
  ownerType: OwnerType
  ownerId: number
  teamId: number
  visitorId: number
  visitorPublicId: string
  ip?: string
  province?: string
  city?: string
  deviceModel?: string
  deviceOs?: string
  deviceBrowser?: string
  deviceType?: string
  entryUrl?: string
  remark: string
  reservedName?: string
  reservedPhone?: string
  reservedAt?: string | null
  closedAt?: string | null
  agentName: string
  agentUsername: string
  lastMessage: LastMessage | null
  lastMessageAt: string | null
  unreadCount: number
  visitorOnline?: boolean
  createdAt: string
}

export interface ConversationDetail {
  id: number
  ownerType: OwnerType
  ownerId: number
  teamId: number
  visitorId: number
  visitorPublicId: string
  ip?: string
  province?: string
  city?: string
  deviceModel?: string
  deviceOs?: string
  deviceBrowser?: string
  deviceType?: string
  entryUrl?: string
  remark: string
  reservedName?: string
  reservedPhone?: string
  reservedAt?: string | null
  closedAt?: string | null
  agentName?: string
  agentUsername?: string
  lastMessageAt: string | null
  visitorOnline?: boolean
  createdAt: string
}

export interface UploadResult {
  type: 'image' | 'video' | 'file'
  url: string
  path: string
  name?: string
  size?: number
  ext?: string
}

export interface IpBlacklistItem {
  id: number
  ip: string
  reason: string
  createdByType?: string
  createdById?: number
  createdAt: string
}

export interface SplashFields {
  splashEnabled?: boolean
  splashAvatar?: string
  splashAvatarThumb?: string
  splashAvatarOriginal?: string
  splashWatermark?: string
}

export interface ServiceHoursFields {
  serviceStart?: string
  serviceEnd?: string
  serviceTimezone?: string
  online?: boolean
}

export interface WelcomeFields {
  welcomeText?: string
  welcomeImage?: string
  welcomeAvatar?: string
  welcomeAvatarThumb?: string
  welcomeAvatarOriginal?: string
}

export interface ChannelProfile {
  nickname: string
  avatar: string
  avatarThumb?: string
  avatarOriginal?: string
  chatSlug?: string
  ownerType?: OwnerType
  splashEnabled?: boolean
  splashAvatar?: string
  splashAvatarThumb?: string
  splashAvatarOriginal?: string
  splashWatermark?: string
  serviceStart?: string
  serviceEnd?: string
  serviceTimezone?: string
  online?: boolean
  welcomeText?: string
  welcomeImage?: string
  welcomeAvatar?: string
  welcomeAvatarThumb?: string
  welcomeAvatarOriginal?: string
}

export interface VisitorSession {
  token: string
  conversationId: number
  visitorPublicId: string
  profile: { nickname: string; avatar: string; avatarThumb?: string; avatarOriginal?: string; chatSlug?: string } & SplashFields & ServiceHoursFields & WelcomeFields
  messages: ChatMessage[]
  closedAt?: string | null
}

export interface StaffChatApi {
  listConversations(params: {
    keyword?: string
    page?: number
    pageSize?: number
  }): Promise<PageResult<Conversation>>
  getConversation(id: number): Promise<ConversationDetail>
  listMessages(id: number, params?: { beforeId?: number; limit?: number }): Promise<ChatMessage[]>
  sendMessage(id: number, payload: { type: MessageType; content: string }): Promise<ChatMessage>
  recallMessage(id: number): Promise<ChatMessage>
  updateRemark(id: number, remark: string): Promise<{ remark: string; updatedAt: string; reservedName?: string; reservedPhone?: string; reservedAt?: string | null }>
  upload(file: File): Promise<UploadResult>
  listIpBlacklist(): Promise<IpBlacklistItem[]>
  addIpBlacklist(payload: { ip: string; reason?: string }): Promise<IpBlacklistItem>
  removeIpBlacklist(id: number): Promise<void>
  closeConversation(id: number): Promise<{ closedAt: string }>
  reopenConversation(id: number): Promise<{ closedAt: string | null }>
  hideConversation(id: number): Promise<void>
  endAllConversations(): Promise<{ hidden: number }>
}

export interface TeamDomain {
  domain: string
  agentId: number | null
  agentName?: string
  agentUsername?: string
  chatUrl?: string
  chatSlug?: string
  source?: 'legacy' | 'pool'
  entryHost?: string
  useForTeam?: boolean
  shared?: boolean
  auto?: boolean
}

export interface TeamAgentLink {
  agentId: number
  agentName: string
  agentUsername: string
  chatUrl: string
  preheatUrl?: string
}

export type PlatformCode = 'qwen' | 'doubao'
export type PlatformStatus = 'enabled' | 'disabled'
export type HostedAccountStatus = 'enabled' | 'disabled' | 'revoked'
export type QrSessionStatus = 'pending' | 'scanned' | 'confirmed' | 'expired' | 'cancelled'
export type DeployLinkStatus = 'published' | 'disabled' | 'revoked'

export interface AdminDeployPlatform {
  name: string
  status?: PlatformStatus
  code?: string
  hasSecret?: boolean
  appSecret?: string
}



export interface TeamDeployPlatform {
  code: string
  name: string
  status: PlatformStatus
}

export interface HostedAccount {
  id: number
  platform: string
  platformName: string
  displayName: string
  accountName: string
  accountId: string
  status: HostedAccountStatus
  usable: boolean
  lastBoundAt?: string | null
  createdAt: string
  updatedAt?: string
}

export interface QrHostSession {
  id: number
  platform: string
  platformName: string
  ticket: string
  status: QrSessionStatus
  qrContent: string
  expiresAt: string
  accountId?: number | null
  createdAt: string
  account?: HostedAccount
}

export interface DeployTarget {
  ownerType: OwnerType
  ownerId: number
  ownerName: string
  chatSlug: string
  chatUrl: string
}

export interface DeployLink {
  id: number
  platform: string
  platformName: string
  title: string
  hostedAccountId: number
  accountName: string
  ownerType: OwnerType
  ownerId: number
  ownerName: string
  chatSlug: string
  chatUrl: string
  publicId: string
  embedUrl: string
  status: DeployLinkStatus
  usable: boolean
  publishedAt?: string | null
  createdAt: string
  updatedAt?: string
  /** 千问 CDN 应用地址（生成成功后才有值） */
  qwenShareUrl?: string
  netlifyUrl?: string
  /** 千问侧会话地址（兼容旧版对话分享） */
  qwenSessionUrl?: string
  /** 发布状态：idle 未发布 / publishing 生成中 / published 已发布 / failed 失败 */
  publishStatus?: DeployPublishStatus
  publishError?: string
  publishedToPlatformAt?: string | null
  /** 渲染模式：live 直达客服 / teaser 落地页 */
  renderMode?: 'teaser' | 'live'
}

export type DeployPublishStatus = 'idle' | 'publishing' | 'published' | 'failed'


