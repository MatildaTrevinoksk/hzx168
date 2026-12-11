export const APP_NAME = '花知晓管理系统'
export const ADMIN_PATH = '/34dd9ab41add8c7f'
export const SESSION_KEY = 'hzx-session-v2'
export const AGENT_SESSION_KEY = 'hzx-agent-session'

export function visitorTokenKey(slug: string) {
  return `hzx-visitor-token:${slug}`
}

export const PRIMARY_ORIGIN = 'https://hzx188.cc'

/**
 * 主站入口：主域名，以及新前端服务器暂时使用的 IP。
 * 用 IP 打开 /c/客服账号 时也按主站处理，不当成自定义域名而判为失效。
 */
const MAIN_HOSTS = new Set(['hzx188.cc', '191.124.5.95'])

export function isCustomChatHost(hostname = window.location.hostname) {
  const host = hostname.replace(/^www\./, '').toLowerCase()
  return !MAIN_HOSTS.has(host) && host !== 'localhost' && host !== '127.0.0.1'
}
