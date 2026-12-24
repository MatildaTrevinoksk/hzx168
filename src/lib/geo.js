const fs = require('fs');
const net = require('net');
const path = require('path');

const DATA_DIR = process.env.IP2REGION_DIR || path.join(__dirname, '../../data');
const V4_PATH = process.env.IP2REGION_IPV4_PATH || path.join(DATA_DIR, 'ip2region_v4.xdb');
const V6_PATH = process.env.IP2REGION_IPV6_PATH || path.join(DATA_DIR, 'ip2region_v6.xdb');

const COUNTRY_ZH = {
  CN: '中国', HK: '香港', MO: '澳门', TW: '台湾',
  US: '美国', CA: '加拿大', MX: '墨西哥',
  JP: '日本', KR: '韩国', KP: '朝鲜',
  SG: '新加坡', MY: '马来西亚', TH: '泰国', VN: '越南', ID: '印度尼西亚', PH: '菲律宾',
  IN: '印度', PK: '巴基斯坦', BD: '孟加拉国',
  GB: '英国', IE: '爱尔兰', FR: '法国', DE: '德国', IT: '意大利', ES: '西班牙', NL: '荷兰',
  BE: '比利时', CH: '瑞士', SE: '瑞典', NO: '挪威', DK: '丹麦', FI: '芬兰', PL: '波兰',
  RU: '俄罗斯', UA: '乌克兰',
  AU: '澳大利亚', NZ: '新西兰',
  BR: '巴西', AR: '阿根廷',
  AE: '阿联酋', SA: '沙特阿拉伯', TR: '土耳其', IL: '以色列',
  ZA: '南非', EG: '埃及', NG: '尼日利亚',
};

const REGION_ZH = {
  'United States': '美国',
  'Philippines': '菲律宾',
  'California': '加利福尼亚',
  'Washington': '华盛顿',
  'New York': '纽约',
  'Texas': '得克萨斯',
  'Florida': '佛罗里达',
  'Illinois': '伊利诺伊',
  'Massachusetts': '马萨诸塞',
  'Virginia': '弗吉尼亚',
  'Georgia': '佐治亚',
  'Oregon': '俄勒冈',
  'Nevada': '内华达',
  'Colorado': '科罗拉多',
  'Pennsylvania': '宾夕法尼亚',
  'New Jersey': '新泽西',
  'Ohio': '俄亥俄',
  'Michigan': '密歇根',
  'North Carolina': '北卡罗来纳',
  'Arizona': '亚利桑那',
  'Metro Manila': '马尼拉大都会',
  'Manila': '马尼拉',
  'Tokyo': '东京',
  'Osaka': '大阪',
  'Seoul': '首尔',
  'Singapore': '新加坡',
  'England': '英格兰',
  'London': '伦敦',
  'Ontario': '安大略',
  'British Columbia': '不列颠哥伦比亚',
  'New South Wales': '新南威尔士',
  'Victoria': '维多利亚',
  'Hanoi': '河内',
  'Bangkok': '曼谷',
  'Jakarta': '雅加达',
  'Kuala Lumpur': '吉隆坡',
};

const CITY_ZH = {
  'Los Angeles': '洛杉矶',
  'San Francisco': '旧金山',
  'San Jose': '圣何塞',
  'San Diego': '圣迭戈',
  'New York': '纽约',
  'Seattle': '西雅图',
  'Miami': '迈阿密',
  'Chicago': '芝加哥',
  'Houston': '休斯敦',
  'Dallas': '达拉斯',
  'Boston': '波士顿',
  'Washington': '华盛顿',
  'Las Vegas': '拉斯维加斯',
  'Phoenix': '凤凰城',
  'Denver': '丹佛',
  'Atlanta': '亚特兰大',
  'Quezon City': '奎松市',
  'Manila': '马尼拉',
  'Tokyo': '东京',
  'Osaka': '大阪',
  'Seoul': '首尔',
  'Singapore': '新加坡',
  'London': '伦敦',
  'Paris': '巴黎',
  'Berlin': '柏林',
  'Frankfurt': '法兰克福',
  'Amsterdam': '阿姆斯特丹',
  'Toronto': '多伦多',
  'Vancouver': '温哥华',
  'Sydney': '悉尼',
  'Melbourne': '墨尔本',
  'Hong Kong': '香港',
};

let v4Searcher = null;
let v6Searcher = null;
let initPromise = null;

function zhName(value, table) {
  if (!value) return '';
  return table[value] || value;
}

function cleanRegion(value) {
  if (!value || value === '0' || value === '内网IP') return '';
  return String(value).trim();
}

function normalizeIp(value) {
  if (!value || typeof value !== 'string') return '';
  let ip = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

function isValidIp(ip) {
  const version = net.isIP(ip);
  return version === 4 || version === 6;
}

const TRUSTED_PROXY_IPS = new Set([
  '127.0.0.1',
  '::1',
  '43.224.227.184',
  '191.124.255.69',
  ...String(process.env.TRUSTED_PROXY_IPS || '')
    .split(',')
    .map((s) => normalizeIp(s))
    .filter(Boolean),
]);

function isTrustedProxyIp(ip) {
  const norm = normalizeIp(ip);
  if (!norm) return true;
  return TRUSTED_PROXY_IPS.has(norm);
}

function getClientIp(req) {
  const headers = req.headers || {};
  const cfIp = normalizeIp(typeof headers['cf-connecting-ip'] === 'string' ? headers['cf-connecting-ip'] : '');
  if (cfIp && isValidIp(cfIp) && !isPrivateIp(cfIp) && !isTrustedProxyIp(cfIp)) {
    return cfIp;
  }
  if (typeof headers['x-forwarded-for'] === 'string' && headers['x-forwarded-for'].trim()) {
    const list = headers['x-forwarded-for']
      .split(',')
      .map((part) => normalizeIp(part))
      .filter((ip) => ip && isValidIp(ip));
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (!isPrivateIp(list[i]) && !isTrustedProxyIp(list[i])) {
        return list[i];
      }
    }
    if (list.length > 0) return list[0];
  }
  const realIp = normalizeIp(typeof headers['x-real-ip'] === 'string' ? headers['x-real-ip'] : '');
  if (realIp && isValidIp(realIp) && !isPrivateIp(realIp) && !isTrustedProxyIp(realIp)) {
    return realIp;
  }
  const sockIp = normalizeIp((req.socket && req.socket.remoteAddress) || '');
  return realIp || sockIp || '';
}

function isPrivateIp(ip) {
  if (!isValidIp(ip)) return true;
  if (net.isIPv4(ip)) {
    return (
      ip === '127.0.0.1' ||
      ip.startsWith('10.') ||
      ip.startsWith('192.168.') ||
      ip.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
    );
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:');
}

function parseRegion(region) {
  const result = { province: '', city: '' };
  if (!region) return result;
  const parts = String(region).split('|');
  const country = cleanRegion(parts[0]);
  const province = cleanRegion(parts[1]);
  const city = cleanRegion(parts[2]);
  const cc = cleanRegion(parts[4] || parts[parts.length - 1]).toUpperCase();
  const isCN = country === '中国' || cc === 'CN';
  if (isCN) {
    result.province = province;
    result.city = city;
    return result;
  }
  result.province = zhName(province, REGION_ZH) || zhName(country, REGION_ZH) || COUNTRY_ZH[cc] || country;
  result.city = zhName(city, CITY_ZH) || zhName(city, REGION_ZH) || city;
  if (result.city && result.city === result.province && (COUNTRY_ZH[cc] || country)) {
    // keep city; if province collapsed to country-level only, that's fine
  }
  return result;
}

async function initGeo() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const { IPv4, IPv6, newWithBuffer, loadContentFromFile } = await import('ip2region.js');
    if (fs.existsSync(V4_PATH)) {
      v4Searcher = newWithBuffer(IPv4, loadContentFromFile(V4_PATH));
    } else {
      console.error('ip2region v4 db missing:', V4_PATH);
    }
    if (fs.existsSync(V6_PATH)) {
      v6Searcher = newWithBuffer(IPv6, loadContentFromFile(V6_PATH));
    } else {
      console.error('ip2region v6 db missing:', V6_PATH);
    }
  })().catch((err) => {
    console.error('ip2region load failed:', err.message);
    initPromise = null;
    throw err;
  });
  return initPromise;
}

async function lookupGeo(ip) {
  const result = { ip: normalizeIp(ip), province: '', city: '' };
  if (!result.ip || !isValidIp(result.ip) || isPrivateIp(result.ip)) return result;
  try {
    await initGeo();
    const searcher = net.isIPv6(result.ip) ? v6Searcher : v4Searcher;
    if (!searcher) return result;
    const region = await searcher.search(result.ip);
    const parsed = parseRegion(region);
    result.province = parsed.province;
    result.city = parsed.city;
  } catch (err) {
    console.error('geo lookup failed:', err.message);
  }
  return result;
}

module.exports = { normalizeIp, isValidIp, getClientIp, isPrivateIp, isTrustedProxyIp, lookupGeo, initGeo };
