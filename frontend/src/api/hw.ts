import type { AgentProfile } from '@/types'
import { plainHttp, unwrap } from '@/api/http'

export interface OperatorEntry {
  valid: boolean
  name: string
  avatar: string
  avatarThumb?: string
}

function pick(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value) return value
  }
  return ''
}

/** 检查话务随机码是否有效，返回对应客服的名称和头像。 */
export async function fetchOperatorEntry(code: string): Promise<OperatorEntry> {
  const { data } = await plainHttp.get(`/hw/${encodeURIComponent(code)}`)
  const raw = (unwrap<Record<string, unknown>>(data) || {}) as Record<string, unknown>
  const agent = (raw.agent && typeof raw.agent === 'object' ? raw.agent : raw) as Record<string, unknown>
  return {
    valid:
      raw.valid !== undefined
        ? Boolean(raw.valid)
        : raw.enabled !== undefined
          ? Boolean(raw.enabled)
          : true,
    name: pick(agent, ['name', 'csNickname', 'nickname', 'username']),
    avatar: pick(agent, ['csAvatar', 'avatar']),
    avatarThumb: pick(agent, ['csAvatarThumb', 'avatarThumb']) || undefined,
  }
}

/** 话务页登录：成功返回结构与客服登录 /api/agent/login 相同。 */
export async function operatorLogin(
  code: string,
  username: string,
  password: string,
): Promise<{ token: string; agent: AgentProfile }> {
  const { data } = await plainHttp.post(`/hw/${encodeURIComponent(code)}/login`, { username, password })
  return unwrap<{ token: string; agent: AgentProfile }>(data)
}
