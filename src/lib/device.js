const GENERIC_MODELS = new Set([
  'iphone',
  'ipad',
  'ipod',
  'android',
  'android 手机',
  'android 平板',
  'windows',
  'windows phone',
  'mac',
  'macos',
  'linux',
  'chromebook',
  'mobile',
  'k',
  'desktop',
  'tablet',
  'phone',
]);

function cleanHint(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim().replace(/^"+|"+$/g, '').trim();
  if (!v || v === 'null' || v === 'undefined' || v === '?0' || v === '?1') return '';
  if (/^mozilla\//i.test(v) || v.length > 80 || /[<>]/.test(v)) return '';
  return v;
}

function isSpecificModel(value) {
  const v = cleanHint(value);
  if (!v) return '';
  if (GENERIC_MODELS.has(v.toLowerCase())) return '';
  return v;
}

function cleanAndroidModel(value) {
  let model = String(value || '').trim();
  model = model.replace(/\s+Build\/.*$/i, '').trim();
  if (/^(wv|mobile|smarttv)$/i.test(model)) return '';
  if (/^[a-z]{2}(?:-[a-z]{2})?$/i.test(model)) return '';
  if (/^android\s/i.test(model) || /^linux$/i.test(model) || /^harmonyos$/i.test(model)) return '';
  return isSpecificModel(model);
}

function parseAndroidModel(ua) {
  const harmony = ua.match(/HarmonyOS;\s*([A-Za-z0-9][A-Za-z0-9._-]{1,40})/i);
  if (harmony) return cleanAndroidModel(harmony[1]);
  const withBuild = ua.match(/Android[^;)]*;\s*(?:[a-z]{2}(?:-[a-z]{2})?;\s*)?([^;)]+?)\s+Build\//i);
  if (withBuild) return cleanAndroidModel(withBuild[1]);
  const inParens = ua.match(/;\s*Android\s+[\d.]+(?:;\s*HarmonyOS)?;\s*([^;)]+?)(?:;|\))/i);
  if (inParens) return cleanAndroidModel(inParens[1]);
  return '';
}

function dottedVersion(raw, parts) {
  const nums = String(raw || '')
    .replace(/_/g, '.')
    .split('.')
    .filter((n) => /^\d+$/.test(n));
  if (!nums.length) return '';
  return nums.slice(0, parts || 2).join('.');
}

function parseDeviceOs(ua, hints) {
  const platform = cleanHint(hints && hints.platform);
  const platformVersion = dottedVersion(cleanHint(hints && hints.platformVersion), 2);
  const text = String(ua || '');

  if (/iPhone|iPad|iPod/.test(text) || (/Macintosh/.test(text) && /Mobile/.test(text)) || /^ios$/i.test(platform)) {
    const fromUa = text.match(/OS (\d+[._]\d+(?:[._]\d+)?)/);
    const ver = platformVersion || (fromUa ? dottedVersion(fromUa[1], 2) : '');
    return ver ? `iOS ${ver}` : 'iOS';
  }
  if (/Android|HarmonyOS|HMSCore|OpenHarmony/i.test(text) || /android/i.test(platform)) {
    const harmony = /HarmonyOS|OpenHarmony|HMSCore/i.test(text) || /harmony/i.test(platform);
    const androidVer = (text.match(/Android\s([\d.]+)/) || [])[1];
    const ver = platformVersion || dottedVersion(androidVer, 2);
    if (harmony) return ver ? `HarmonyOS ${ver}` : 'HarmonyOS';
    return ver ? `Android ${ver}` : 'Android';
  }
  if (/Windows Phone/i.test(text)) return 'Windows Phone';
  if (/Windows NT/i.test(text) || /^windows$/i.test(platform)) {
    if (platformVersion) {
      const major = Number(platformVersion.split('.')[0]);
      if (major >= 13) return 'Windows 11';
      if (major >= 10) return 'Windows 10';
    }
    if (/Windows NT 10\.0/.test(text)) return 'Windows';
    if (/Windows NT 6\.3/.test(text)) return 'Windows 8.1';
    if (/Windows NT 6\.1/.test(text)) return 'Windows 7';
    return 'Windows';
  }
  if (/Macintosh|Mac OS X/i.test(text) || /^mac(os)?$/i.test(platform)) {
    const fromUa = text.match(/Mac OS X (\d+[._]\d+(?:[._]\d+)?)/);
    const ver = platformVersion || (fromUa ? dottedVersion(fromUa[1], 2) : '');
    return ver ? `macOS ${ver}` : 'macOS';
  }
  if (/CrOS/.test(text)) return 'ChromeOS';
  if (/Linux/i.test(text) || /^linux$/i.test(platform)) return 'Linux';
  return platform;
}

function parseDeviceBrowser(ua, hints) {
  const hintBrowser = isSpecificModel(hints && hints.browser);
  if (hintBrowser) return hintBrowser;
  const text = String(ua || '');
  const ch = String((hints && hints.uaCh) || '');
  if (/MicroMessenger/i.test(text)) return '微信';
  if (/QQ\//i.test(text)) return 'QQ';
  if (/SamsungBrowser\/([\d.]+)/i.test(text)) return 'Samsung Internet';
  if (/HuaweiBrowser|Hb\//i.test(text)) return '华为浏览器';
  if (/UCBrowser|UCWEB/i.test(text)) return 'UC';
  if (/Edg(?:e|A|iOS)?\/([\d.]+)/i.test(text) || /Microsoft Edge/i.test(ch)) return 'Edge';
  if (/OPR\/|Opera/i.test(text)) return 'Opera';
  if (/Firefox\/|FxiOS\//i.test(text)) return 'Firefox';
  if (/CriOS\/|Chrome\/|Chromium/i.test(text) && !/Edg/i.test(text)) return 'Chrome';
  if (/Safari\//i.test(text) && /Version\//i.test(text)) return 'Safari';
  if (/Safari\//i.test(text) && !/Chrome|Chromium|Android/i.test(text)) return 'Safari';
  if (/Google Chrome/i.test(ch)) return 'Chrome';
  return '';
}

function parseDeviceType(ua, hints, model) {
  const platform = `${cleanHint(hints && hints.platform)} ${ua} ${model}`.toLowerCase();
  if (/ipad/.test(platform) || (/macintosh/.test(platform) && /mobile/.test(platform))) return 'tablet';
  if (/tablet|\bsm-t\d|\bsm-x\d|\bpad\b|lenovo tb/.test(platform)) return 'tablet';
  if (/iphone|ipod|android|windows phone|mobile/.test(platform) && !/ipad|tablet/.test(platform)) return 'phone';
  if (/windows|mac|cros|linux/.test(platform)) return 'pc';
  return '';
}

function parseDevice(ua, hints) {
  const text = String(ua || '');
  const hintModel = isSpecificModel(hints && hints.model);
  let deviceType = '';
  let deviceModel = hintModel;

  if (/iPad/.test(text) || (/Macintosh/.test(text) && /Mobile/.test(text))) {
    deviceType = 'tablet';
  } else if (/iPhone|iPod/.test(text)) {
    deviceType = 'phone';
  } else if (/Android|HarmonyOS|HMSCore|OpenHarmony/i.test(text)) {
    deviceType = /Tablet|\bSM-T\d|\bSM-X\d|\bPad\b|Lenovo TB/i.test(text) ? 'tablet' : 'phone';
    deviceModel = deviceModel || parseAndroidModel(text);
  } else if (/Windows Phone/i.test(text)) {
    deviceType = 'phone';
  } else if (/Windows NT|Macintosh|Mac OS X|CrOS|Linux/i.test(text) || cleanHint(hints && hints.platform)) {
    deviceType = parseDeviceType(text, hints, deviceModel) || 'pc';
  }
  if (!deviceType) deviceType = parseDeviceType(text, hints, deviceModel);

  return {
    deviceModel: deviceModel || '',
    deviceType: deviceType || '',
    deviceOs: parseDeviceOs(text, hints),
    deviceBrowser: parseDeviceBrowser(text, hints),
  };
}

function sanitizeClientModel(value) {
  if (typeof value !== 'string') return '';
  return cleanHint(value.trim().slice(0, 80));
}

function collectDeviceInput(req) {
  const body = (req && req.body) || {};
  const headers = (req && req.headers) || {};
  const clientModel = sanitizeClientModel(body.deviceModel || body.device);
  const hints = {
    model: clientModel || body.model || headers['sec-ch-ua-model'],
    platform: body.platform || headers['sec-ch-ua-platform'],
    platformVersion: body.platformVersion || headers['sec-ch-ua-platform-version'],
    browser: body.browser || body.deviceBrowser,
    uaCh: headers['sec-ch-ua'] || '',
  };
  const ua = String(body.userAgent || body.ua || headers['user-agent'] || '').slice(0, 512);
  const parsed = parseDevice(ua, hints);
  if (clientModel) parsed.deviceModel = clientModel;
  return { userAgent: ua, ...parsed };
}

module.exports = { parseDevice, collectDeviceInput, cleanHint, isSpecificModel, sanitizeClientModel };
