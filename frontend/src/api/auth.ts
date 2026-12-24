import type { AuthPayload, PublicUser } from '@/types'
import { http, unwrap } from '@/api/http'

export interface CaptchaConfig {
  enabled: boolean
  provider: 'turnstile'
  siteKey: string
  configured?: boolean
}

export async function fetchCaptchaConfig(): Promise<CaptchaConfig> {
  const { data } = await http.get('/auth/captcha-config')
  return unwrap<CaptchaConfig>(data)
}

export async function login(username: string, password: string): Promise<AuthPayload> {
  const { data } = await http.post('/auth/login', { username, password })
  return unwrap<AuthPayload>(data)
}

export async function register(payload: {
  username: string
  password: string
  turnstileToken: string
  inviteCode?: string
}): Promise<AuthPayload> {
  const { data } = await http.post('/auth/register', payload)
  return unwrap<AuthPayload>(data)
}

export async function fetchMe(): Promise<PublicUser> {
  const { data } = await http.get('/auth/me')
  return unwrap<PublicUser>(data)
}

export async function logout(): Promise<void> {
  await http.post('/auth/logout')
}
