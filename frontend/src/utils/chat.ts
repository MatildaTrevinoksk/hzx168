import type { ChatMessage, LastMessage, MessageType, UploadResult } from '@/types'
import { htmlExportConfig } from '@/config'

export function formatSeatQuota(value?: number | null): string {
  if (value === -1) return '不可创建'
  if (value === 0) return '不限制'
  if (typeof value === 'number') return String(value)
  return '—'
}

export function canCreateSeat(seatQuota: number, enabledAgentCount: number): boolean {
  if (seatQuota === -1) return false
  if (seatQuota === 0) return true
  return enabledAgentCount < seatQuota
}

export function resolveMediaUrl(content: string): string {
  if (!content) return ''
  const raw = content.trim()
  const exported = htmlExportConfig()
  if (raw.startsWith('/uploads/')) return exported ? `${exported.origin}${raw}` : raw
  if (!/^https?:\/\//i.test(raw)) return raw
  try {
    const url = new URL(raw)
    if (!url.pathname.startsWith('/uploads/')) return raw
    const mediaHost = url.hostname.replace(/^www\./, '').toLowerCase()
    const knownHosts = new Set(['hzx188.cc', 'hzx168.cc', 'ruan.962523.com', 'air666888.cc', 'xiaoshumeng.top', 'xingyiyun.top', 'ywbpkj.top', 'lkmrm.top', 'yncx.top'])
    if (knownHosts.has(mediaHost)) return exported ? `${exported.origin}${url.pathname}${url.search}` : `${url.pathname}${url.search}`
    if (typeof location !== 'undefined' && url.origin === location.origin) {
      return `${url.pathname}${url.search}`
    }
    return raw
  } catch {
    return raw
  }
}

export function previewMessage(message?: LastMessage | null): string {
  if (!message) return '暂无消息'
  if (message.recalled) return '已撤回'
  if (message.type === 'image') return '[图片]'
  if (message.type === 'image_text') return message.text?.trim() || '[图片]'
  if (message.type === 'video') return '[视频]'
  if (message.type === 'file') return message.fileName ? `[文件] ${message.fileName}` : '[文件]'
  return message.content || ''
}

export function reservedParts(item: {
  reservedName?: string | null
  reservedPhone?: string | null
  remark?: string | null
}): { name: string; phone: string; line: string } {
  let name = (item.reservedName || '').trim()
  let phone = (item.reservedPhone || '').trim()
  const remark = (item.remark || '').trim()
  if (!phone || !name) {
    const match = remark.match(/^(1[3-9]\d{9})\s+(.+)$/)
    if (match) {
      phone = phone || match[1]
      name = name || match[2].trim()
    }
  }
  const line = phone && name ? `${phone} ${name}` : phone || name || remark
  return { name, phone, line }
}

export function reservedContactLine(item: {
  reservedName?: string | null
  reservedPhone?: string | null
  remark?: string | null
}): string {
  return reservedParts(item).line
}

export function conversationPreview(item: {
  lastMessage?: LastMessage | null
  reservedAt?: string | null
}): string {
  const preview = previewMessage(item.lastMessage)
  const hasReal = Boolean(item.lastMessage) && Boolean(preview) && preview !== '暂无消息'
  if (item.reservedAt && !hasReal) return '预留了联系方式'
  return preview
}

export function formatClock(value?: string | null): string {
  if (!value) return ''
  return new Date(value).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function formatReadAt(value?: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const tz = 'Asia/Shanghai'
  const today = new Date().toLocaleDateString('zh-CN', { timeZone: tz })
  const day = date.toLocaleDateString('zh-CN', { timeZone: tz })
  const time = date.toLocaleTimeString('zh-CN', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  if (today === day) return time
  return `${date.toLocaleDateString('zh-CN', { timeZone: tz, month: '2-digit', day: '2-digit' })} ${time}`
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

export function formatListTime(value?: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return formatClock(value)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  if (isYesterday) return '昨天'
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()}`
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

export function initialOf(name?: string | null): string {
  const text = (name || '').trim()
  return text ? text.slice(0, 1).toUpperCase() : '客'
}

function copyWithExecCommand(text: string): boolean {
  const el = document.createElement('input')
  el.type = 'text'
  el.value = text
  el.setAttribute('readonly', 'readonly')
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;outline:none;opacity:0;z-index:99999;'
  document.body.appendChild(el)
  el.focus()
  el.select()
  el.setSelectionRange(0, text.length)
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  document.body.removeChild(el)
  return ok
}

export async function copyText(text: string): Promise<void> {
  // WeChat Android WebView often has clipboard.writeText but it does not actually copy.
  // execCommand must run synchronously in the user-gesture stack, so try it first.
  if (copyWithExecCommand(text)) return
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await Promise.race([
        navigator.clipboard.writeText(text),
        new Promise<never>((_, reject) => {
          window.setTimeout(() => reject(new Error('clipboard timeout')), 800)
        }),
      ])
      return
    } catch {
      // fall through to caller fallback
    }
  }
  throw new Error('复制失败')
}

export function openCopyFallback(text: string) {
  document.getElementById('hzx-copy-fallback')?.remove()

  const mask = document.createElement('div')
  mask.id = 'hzx-copy-fallback'
  mask.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;'

  const box = document.createElement('div')
  box.style.cssText = 'width:100%;max-width:360px;background:#fff;border-radius:12px;padding:20px 16px 16px;box-shadow:0 8px 24px rgba(0,0,0,.18);box-sizing:border-box;'

  const title = document.createElement('p')
  title.textContent = '长按下方链接复制'
  title.style.cssText = 'margin:0 0 12px;font-size:15px;font-weight:600;color:#1a2b28;line-height:1.5;'

  const input = document.createElement('input')
  input.type = 'text'
  input.value = text
  input.readOnly = true
  input.setAttribute('inputmode', 'none')
  input.style.cssText = 'display:block;width:100%;box-sizing:border-box;margin:0 0 16px;padding:10px 12px;border:1px solid #d7ebe7;border-radius:8px;font-size:16px;line-height:1.5;color:#1677ff;background:#f7fbfa;-webkit-user-select:all;user-select:all;-webkit-touch-callout:default;'

  const btn = document.createElement('button')
  btn.type = 'button'
  btn.textContent = '关闭'
  btn.style.cssText = 'display:block;width:100%;height:44px;border:0;border-radius:8px;background:#0e8f82;color:#fff;font-size:16px;cursor:pointer;'

  function close() {
    mask.remove()
  }
  btn.addEventListener('click', close)
  mask.addEventListener('click', (event) => {
    if (event.target === mask) close()
  })

  box.append(title, input, btn)
  mask.append(box)
  document.body.append(mask)

  window.requestAnimationFrame(() => {
    input.focus()
    input.setSelectionRange(0, text.length)
  })
}

export function chatSocketUrl(token: string): string {
  const exported = htmlExportConfig()
  if (exported) {
    const wsOrigin = exported.origin.replace(/^http/i, 'ws')
    return `${wsOrigin}/ws/cs?token=${encodeURIComponent(token)}`
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${location.host}/ws/cs?token=${encodeURIComponent(token)}`
}

export function isMediaType(type: MessageType): type is 'image' | 'video' {
  return type === 'image' || type === 'video'
}

export function fileMessageContent(uploaded: UploadResult): string {
  return JSON.stringify({
    path: uploaded.path,
    name: uploaded.name || '',
    size: uploaded.size || 0,
    ext: uploaded.ext || '',
  })
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export function fileNameFromUrl(value: string): string {
  try {
    const url = new URL(value.trim())
    const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '')
    return last || 'file'
  } catch {
    const last = value.split('?')[0].split('/').filter(Boolean).pop() || ''
    return last || 'file'
  }
}

export function fileLinkContent(url: string, name?: string): string {
  const path = url.trim()
  const fileName = (name || '').trim() || fileNameFromUrl(path)
  return JSON.stringify({ path, name: fileName.slice(0, 255) })
}

export function formatFileSize(bytes?: number | null): string {
  const value = Number(bytes) || 0
  if (value <= 0) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`
  return `${(value / (1024 * 1024)).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`
}


export function welcomePair(list: ChatMessage[]): { text: ChatMessage; image: ChatMessage } | null {
  if (list.length < 2) return null
  const first = list[0]
  const second = list[1]
  if (first.senderType === 'visitor' || second.senderType === 'visitor') return null
  if (first.recalled || second.recalled) return null
  const types = [first.type, second.type].sort().join(',')
  if (types !== 'image,text') return null
  return {
    text: first.type === 'text' ? first : second,
    image: first.type === 'image' ? first : second,
  }
}

export type LinkSegment = { text: string; href?: string }

export function linkSegments(text: string): LinkSegment[] {
  if (!text) return []
  const re = /(https?:\/\/[^\s<>"'\u3000-\u303F\uFF00-\uFFEF]+|www\.[^\s<>"'\u3000-\u303F\uFF00-\uFFEF]+)/gi
  const parts: LinkSegment[] = []
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) })
    let raw = match[0]
    let trailing = ''
    const clip = raw.match(/^(.*?)([.,;:!?）】》」』]+)$/)
    if (clip) {
      raw = clip[1]
      trailing = clip[2]
    }
    const href = raw.startsWith('www.') ? `https://${raw}` : raw
    if (isHttpUrl(href)) {
      parts.push({ text: raw, href })
      if (trailing) parts.push({ text: trailing })
    } else {
      parts.push({ text: match[0] })
    }
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts.length ? parts : [{ text }]
}
