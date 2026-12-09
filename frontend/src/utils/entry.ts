/** 会话来源只记我们自己的页面，不记外站跳转或 referrer。 */
const OFFICIAL_HOST = 'hzx168.cc'

/** 常见来源站、CDN、中间跳转，工作台里不展示这些链接。 */
const FOREIGN_HOST_SUFFIXES = [
  'toutiaoimg.com',
  'toutiao.com',
  'pstatp.com',
  'byteimg.com',
  'douyin.com',
  'douyinpic.com',
  'douyinstatic.com',
  'iesdouyin.com',
  'snssdk.com',
  'ixigua.com',
  'weixin.qq.com',
  'qq.com',
  'qpic.cn',
  'gtimg.com',
  'idqqimg.com',
  'weibo.com',
  'sinaimg.cn',
  'baidu.com',
  'bdimg.com',
  'bdstatic.com',
  'google.com',
  'gstatic.com',
  'googleusercontent.com',
  'facebook.com',
  'fbcdn.net',
  'alicdn.com',
]

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

function sameHost(a: string, b: string) {
  return !!a && !!b && a === b
}

export function isForeignEntryHost(host?: string | null) {
  const h = (host || '').replace(/^www\./, '').toLowerCase()
  if (!h) return true
  return FOREIGN_HOST_SUFFIXES.some((suffix) => h === suffix || h.endsWith(`.${suffix}`))
}

export function isOwnEntryUrl(url?: string | null, ownHost?: string) {
  const raw = (url || '').trim()
  if (!raw) return false
  const host = hostOf(raw)
  if (!host) return false
  if (isForeignEntryHost(host)) return false
  const allowed = (ownHost || '').replace(/^www\./, '').toLowerCase()
  if (allowed && sameHost(host, allowed)) return true
  if (host === OFFICIAL_HOST || host.endsWith(`.${OFFICIAL_HOST}`)) return true
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  } catch {
    return false
  }
  return true
}

export function displayEntryUrl(url?: string | null) {
  const raw = (url || '').trim()
  return isOwnEntryUrl(raw) ? raw : ''
}

export function collectEntryPayload() {
  const pageUrl = typeof location !== 'undefined' ? String(location.href || '').trim() : ''
  let outerUrl = ''
  try {
    if (typeof window !== 'undefined' && window.top && window.top !== window.self) {
      outerUrl = String(window.top.location.href || '').trim()
    }
  } catch {
    // 跨域父页或外站跳转：不采集 referrer，只记当前页
    outerUrl = ''
  }
  const payload: { entryUrl?: string; pageUrl?: string; outerUrl?: string } = {}
  if (pageUrl && isOwnEntryUrl(pageUrl, hostOf(pageUrl))) {
    payload.entryUrl = pageUrl
    payload.pageUrl = pageUrl
  }
  const pageHost = hostOf(pageUrl)
  if (outerUrl && outerUrl !== pageUrl && isOwnEntryUrl(outerUrl, pageHost)) {
    payload.outerUrl = outerUrl
  }
  return payload
}

export function entryHostLabel(url?: string | null) {
  const raw = displayEntryUrl(url)
  if (!raw) return ''
  return hostOf(raw)
}
