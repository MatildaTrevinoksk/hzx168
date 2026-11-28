type HighEntropy = {
  model?: string
  platform?: string
  platformVersion?: string
}

type NavigatorUAData = {
  platform?: string
  getHighEntropyValues?: (hints: string[]) => Promise<HighEntropy>
}

function clean(value: string, max: number) {
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function isGenericModel(value: string) {
  return !value || /^(k|wv|mobile|smarttv|linux|android|iphone|ipad|mac|windows|harmonyos)$/i.test(value)
}

function androidModelFromUa(ua: string) {
  const harmony = ua.match(/HarmonyOS;\s*([A-Za-z0-9][A-Za-z0-9._-]{1,40})/i)
  if (harmony) return harmony[1]
  const withBuild = ua.match(/Android[^;)]*;\s*(?:[a-z]{2}(?:-[a-z]{2})?;\s*)?([^;)]+?)\s+Build\//i)
  if (withBuild) return withBuild[1].replace(/\s+Build\/.*$/i, '').trim()
  const inParens = ua.match(/;\s*Android\s+[\d.]+(?:;\s*HarmonyOS)?;\s*([^;)]+?)(?:;|\))/i)
  if (inParens) return inParens[1].replace(/\s+Build\/.*$/i, '').trim()
  const loose = ua.match(/Android [^;]*;\s*([^)]+?)(?:\s+Build\/|\s+wv\)|\))/)
  if (loose) return loose[1].replace(/\s+Build\/.*$/i, '').trim()
  return ''
}

async function hintsFromClient(): Promise<HighEntropy | null> {
  const uaData = (navigator as Navigator & { userAgentData?: NavigatorUAData }).userAgentData
  if (!uaData?.getHighEntropyValues) return uaData?.platform ? { platform: uaData.platform } : null
  try {
    return await uaData.getHighEntropyValues(['model', 'platform', 'platformVersion'])
  } catch {
    return uaData.platform ? { platform: uaData.platform } : null
  }
}

export function deviceTypeLabel(type?: string) {
  if (type === 'phone') return '手机'
  if (type === 'tablet') return '平板'
  if (type === 'pc') return '电脑'
  return ''
}

export function deviceTitle(item: { deviceModel?: string; deviceOs?: string }) {
  return (item.deviceModel || '').trim() || (item.deviceOs || '').trim()
}

export function deviceSubline(item: { deviceModel?: string; deviceOs?: string; deviceBrowser?: string }) {
  const model = (item.deviceModel || '').trim()
  const os = (item.deviceOs || '').trim()
  const browser = (item.deviceBrowser || '').trim()
  if (model) return [os, browser].filter(Boolean).join(' · ')
  return browser
}

export async function detectVisitorDevice() {
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent || '' : ''
  const hints = typeof navigator !== 'undefined' ? await hintsFromClient() : null
  const hintModel = clean(hints?.model || '', 64)
  const fromUa = clean(androidModelFromUa(userAgent), 64)
  const model = !isGenericModel(hintModel) ? hintModel : !isGenericModel(fromUa) ? fromUa : ''

  return {
    model,
    userAgent: clean(userAgent, 512),
    platform: clean(hints?.platform || '', 64),
    platformVersion: clean(hints?.platformVersion || '', 64),
  }
}
