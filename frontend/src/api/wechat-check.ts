
import { http, unwrap } from './http'

export type WechatKind = 'safe' | 'continue' | 'blocked'

export interface WechatCheckItem {
  domain: string
  kind: WechatKind
  status_text: string
  description: string
}

export interface WechatCheckResult {
  id?: string | number
  items: WechatCheckItem[]
  safe: number
  continue: number
  blocked: number
  fail: number
  message?: string
}

const KIND_MAP: Record<string, WechatKind> = {
  safe: 'safe',
  normal: 'safe',
  ok: 'safe',
  正常: 'safe',
  未拦截: 'safe',
  continue: 'continue',
  继续访问: 'continue',
  blocked: 'blocked',
  stop: 'blocked',
  停止访问: 'blocked',
}

export function normalizeWechatKind(raw: unknown): WechatKind | null {
  if (raw == null || raw === '') return null
  const key = String(raw).trim()
  return KIND_MAP[key] || KIND_MAP[key.toLowerCase()] || null
}

export function wechatKindLabel(kind: WechatKind | string | null | undefined): string {
  const k = normalizeWechatKind(kind)
  if (k === 'continue') return '继续访问'
  if (k === 'blocked') return '停止访问'
  if (k === 'safe') return '正常'
  return '—'
}

export function wechatKindTagType(kind: WechatKind | string | null | undefined): 'success' | 'warning' | 'danger' | 'info' {
  const k = normalizeWechatKind(kind)
  if (k === 'continue') return 'warning'
  if (k === 'blocked') return 'danger'
  if (k === 'safe') return 'success'
  return 'info'
}

function pickText(...vals: unknown[]): string {
  for (const v of vals) {
    if (v == null) continue
    const s = String(v).trim()
    if (s && !KIND_MAP[s] && !KIND_MAP[s.toLowerCase()]) return s
  }
  for (const v of vals) {
    if (v == null) continue
    const s = String(v).trim()
    if (s) return s
  }
  return ''
}

function inferKindFromText(text: string): WechatKind | null {
  if (!text) return null
  if (/已停止访问该网页|已停止访问/.test(text)) return 'blocked'
  if (/继续访问|谨慎访问|复制粘贴|已被微信拦截|未完成\s*ICP|非微信官方/.test(text)) return 'continue'
  if (/^正常$|未拦截/.test(text)) return 'safe'
  return null
}

export function normalizeWechatItem(raw: any): WechatCheckItem {
  const domain = String(raw?.domain || raw?.url || raw?.host || raw?.probe_url || '').trim()
  const statusText = pickText(
    raw?.status_text,
    raw?.statusText,
    raw?.wechat_status,
    raw?.wechat_text,
    raw?.copy,
    raw?.status,
    raw?.description,
    raw?.msg,
    raw?.message,
  )
  const description = pickText(raw?.description, raw?.msg, raw?.message, raw?.detail)
  const kind =
    normalizeWechatKind(raw?.kind) ||
    normalizeWechatKind(raw?.result) ||
    normalizeWechatKind(raw?.state) ||
    normalizeWechatKind(raw?.verdict) ||
    inferKindFromText(statusText) ||
    inferKindFromText(description) ||
    'safe'
  return { domain, kind, status_text: statusText, description }
}

function normalizeResult(data: any): WechatCheckResult {
  const list = data?.items || data?.results || data?.list || data?.rows || []
  const items = (Array.isArray(list) ? list : []).map(normalizeWechatItem)
  const counted = items.reduce(
    (acc, it) => {
      if (it.kind === 'continue') acc.continue += 1
      else if (it.kind === 'blocked') acc.blocked += 1
      else if (it.kind === 'safe') acc.safe += 1
      else acc.fail += 1
      return acc
    },
    { safe: 0, continue: 0, blocked: 0, fail: 0 },
  )
  const fail = Number(data?.fail ?? data?.errors ?? data?.unknown ?? counted.fail) || counted.fail
  return {
    id: data?.id ?? data?.job_id ?? data?.check_id ?? data?.batch_id,
    items,
    safe: Number(data?.safe ?? counted.safe) || counted.safe,
    continue: Number(data?.continue ?? counted.continue) || counted.continue,
    blocked: Number(data?.blocked ?? data?.stop ?? counted.blocked) || counted.blocked,
    fail,
    message: data?.message,
  }
}

const CHECK_TIMEOUT = 15 * 60 * 1000
const TEAM_CHECK_BASE = '/team/wechat-check'
const ADMIN_CHECK_BASE = '/admin/wechat-check'

async function postWechatCheck(
  base: string,
  body: { text?: string; domains?: string[] },
): Promise<WechatCheckResult> {
  const { data } = await http.post(base, body, { timeout: CHECK_TIMEOUT })
  return normalizeResult(unwrap(data) as any)
}

async function uploadWechatCheckFile(base: string, file: File): Promise<WechatCheckResult> {
  const form = new FormData()
  form.append('file', file)
  const { data } = await http.post(`${base}/upload`, form, {
    timeout: CHECK_TIMEOUT,
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return normalizeResult(unwrap(data) as any)
}

export async function runWechatCheck(body: { text?: string; domains?: string[] }): Promise<WechatCheckResult> {
  return postWechatCheck(TEAM_CHECK_BASE, body)
}

export async function uploadWechatCheckTxt(file: File): Promise<WechatCheckResult> {
  return uploadWechatCheckFile(TEAM_CHECK_BASE, file)
}

export async function runAdminWechatCheck(body: { text?: string; domains?: string[] }): Promise<WechatCheckResult> {
  return postWechatCheck(ADMIN_CHECK_BASE, body)
}

export async function uploadAdminWechatCheckTxt(file: File): Promise<WechatCheckResult> {
  return uploadWechatCheckFile(ADMIN_CHECK_BASE, file)
}

function filenameFromDisposition(header: string | undefined, fallback: string): string {
  if (!header) return fallback
  const utf = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (utf?.[1]) {
    try {
      return decodeURIComponent(utf[1])
    } catch {
      return utf[1]
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header)
  return plain?.[1] || fallback
}

async function downloadWechatCheckFile(base: string, id: string | number, format: 'csv' | 'txt'): Promise<void> {
  const res = await http.get(`${base}/${id}/download`, {
    params: { format },
    responseType: 'blob',
    timeout: 120000,
  })
  const blob = new Blob([res.data])
  const name = filenameFromDisposition(res.headers?.['content-disposition'], `微信域名检测.${format}`)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function downloadWechatCheck(id: string | number, format: 'csv' | 'txt'): Promise<void> {
  return downloadWechatCheckFile(TEAM_CHECK_BASE, id, format)
}

export function downloadAdminWechatCheck(id: string | number, format: 'csv' | 'txt'): Promise<void> {
  return downloadWechatCheckFile(ADMIN_CHECK_BASE, id, format)
}

export function saveWechatCheckLocal(items: WechatCheckItem[], format: 'csv' | 'txt'): void {
  let content = ''
  let name = `微信域名检测.${format}`
  if (format === 'csv') {
    const rows = [['域名', '状态', '原文案', '说明'].join(',')]
    for (const it of items) {
      const cells = [it.domain, wechatKindLabel(it.kind), it.status_text, it.description].map((v) => {
        const s = String(v ?? '')
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
      })
      rows.push(cells.join(','))
    }
    content = `\uFEFF${rows.join('\n')}`
    name = '微信域名检测.csv'
  } else {
    const lines = items.map((it) => `${it.domain}\t${wechatKindLabel(it.kind)}\t${it.status_text || it.description || ''}`.trim())
    content = `域名\t状态\t原文案\n${lines.join('\n')}\n`
  }
  const blob = new Blob([content], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function parseDomainText(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    line = line.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim().toLowerCase()
    line = line.replace(/^\*\./, '')
    if (!line || !line.includes('.')) continue
    if (seen.has(line)) continue
    seen.add(line)
    out.push(line)
  }
  return out
}

export function isMainSiteDomain(domain: string): boolean {
  const host = String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/\/.*$/, '')
  return host === 'hzx188.cc' || host === 'www.hzx188.cc'
}

