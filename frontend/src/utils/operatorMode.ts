const OPERATOR_CODE_KEY = 'hzx-operator-code'

/** 话务页登录时记下这个话务地址的随机码；普通登录会清掉。 */
export function getOperatorCode(): string {
  try {
    return localStorage.getItem(OPERATOR_CODE_KEY) || ''
  } catch {
    return ''
  }
}

export function setOperatorCode(code: string) {
  try {
    if (code) localStorage.setItem(OPERATOR_CODE_KEY, code)
    else localStorage.removeItem(OPERATOR_CODE_KEY)
  } catch {
    // 忽略存储不可用
  }
}

export function clearOperatorCode() {
  setOperatorCode('')
}

export function operatorLoginPath(code: string): string {
  return code ? `/hw/${encodeURIComponent(code)}` : '/login'
}

export function operatorChatsPath(code: string): string {
  return code ? `/hw/${encodeURIComponent(code)}/chats` : '/agent/chats'
}
