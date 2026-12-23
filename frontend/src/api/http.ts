import axios, { type AxiosInstance } from 'axios'
import { AGENT_SESSION_KEY, SESSION_KEY, htmlExportConfig } from '@/config'
import { resolveMediaUrl } from '@/utils/chat'

function readStoredToken(key: string): string {
  const raw = localStorage.getItem(key)
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as { token?: string }
    return parsed.token || ''
  } catch {
    return ''
  }
}

function attachErrorInterceptor(client: AxiosInstance) {
  client.interceptors.response.use(
    (response) => response,
    (error) => {
      const status = error.response && error.response.status
      const message =
        status === 413
          ? '文件太大，请压缩或换一张较小的图片后再上传'
          : (error.response && error.response.data && error.response.data.message) ||
            error.message ||
            '请求失败'
      return Promise.reject(new Error(message))
    },
  )
}

function createClient() {
  const client = axios.create({
    baseURL: htmlExportConfig() ? `${htmlExportConfig()!.origin}/api` : '/api',
    timeout: 15000,
  })
  attachErrorInterceptor(client)
  return client
}

export const http = createClient()
http.interceptors.request.use((config) => {
  const token = readStoredToken(SESSION_KEY)
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

export const agentHttp = createClient()
agentHttp.interceptors.request.use((config) => {
  const token = readStoredToken(AGENT_SESSION_KEY)
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

export const plainHttp = createClient()

export function withVisitorToken(token: string) {
  const client = createClient()
  client.interceptors.request.use((config) => {
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  })
  return client
}

function rewriteUploadUrls(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return resolveMediaUrl(value)
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = rewriteUploadUrls(value[i], seen)
    return value
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) record[key] = rewriteUploadUrls(record[key], seen)
  return value
}

export function unwrap<T>(payload: { code: number; data: T }): T {
  return rewriteUploadUrls(payload.data) as T
}
