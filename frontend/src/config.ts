export const APP_NAME = '花知晓管理系统'
export const ADMIN_PATH = '/34dd9ab41add8c7f'
export const SESSION_KEY = 'hzx-session-v2'
export const AGENT_SESSION_KEY = 'hzx-agent-session'

export function visitorTokenKey(slug: string) {
  return `hzx-visitor-token:${slug}`
}

export const PRIMARY_ORIGIN = 'https://hzx168.cc'

export function isCustomChatHost(hostname = window.location.hostname) {
  const host = hostname.replace(/^www\./, '').toLowerCase()
  return host !== 'hzx168.cc' && host !== 'localhost' && host !== '127.0.0.1'
}
