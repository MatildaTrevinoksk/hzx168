export const APP_NAME = 'air管理系统'
export const ADMIN_PATH = '/34dd9ab41add8c7f'
export const SESSION_KEY = 'hzx-session-v2'
export const AGENT_SESSION_KEY = 'hzx-agent-session'

export function visitorTokenKey(slug: string) {
  return `hzx-visitor-token:${slug}`
}

export const PRIMARY_ORIGIN = 'https://air666888.cc'

/**
 * 主站入口：主域名，以及新前端服务器暂时使用的 IP。
 * 用 IP 打开 /c/客服账号 时也按主站处理，不当成自定义域名而判为失效。
 */
/**
 * 固定链接导出的 HTML 客服文件：放在其他平台/其他域名下打开时，页面里会先设置
 * window.__HZX_HTML_EXPORT__ = { slug, origin }。此时按主站的 /c/slug 方式进入对应对话，
 * 接口、WebSocket、上传文件都指向 origin（部署主站）。
 */
export interface HtmlExportConfig {
  slug: string
  origin: string
}

export function htmlExportConfig(): HtmlExportConfig | null {
  if (typeof window === 'undefined') return null
  const cfg = (window as unknown as { __HZX_HTML_EXPORT__?: Partial<HtmlExportConfig> }).__HZX_HTML_EXPORT__
  if (!cfg || typeof cfg.slug !== 'string' || !cfg.slug) return null
  const origin = typeof cfg.origin === 'string' && /^https?:\/\//i.test(cfg.origin) ? cfg.origin.replace(/\/+$/, '') : PRIMARY_ORIGIN
  return { slug: cfg.slug, origin }
}

const MAIN_HOSTS = new Set(['air666888.cc', 'hzx188.cc', '191.124.5.95'])

export function isCustomChatHost(hostname = window.location.hostname) {
  if (htmlExportConfig()) return false
  const host = hostname.replace(/^www\./, '').toLowerCase()
  return !MAIN_HOSTS.has(host) && host !== 'localhost' && host !== '127.0.0.1'
}
