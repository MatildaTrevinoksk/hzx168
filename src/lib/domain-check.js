'use strict';

/**
 * 域名三项检测：
 *   1. 微信是否未拦截
 *   2. 注册商是否为国际注册商
 *   3. 是否未被墙
 *
 * 结果带内存缓存（默认 6 小时），避免重复请求。
 */

const { Resolver } = require('dns').promises;

const cache = new Map();
const TTL = 6 * 60 * 60 * 1000;

// 国际注册商白名单（IANA ID / 常见名称关键词）
const INTL_REGISTRAR_HINTS = [
  'godaddy', 'namecheap', 'namesilo', 'dynadot', 'enom', 'tucows',
  'network solutions', 'gandi', 'porkbun', 'cloudflare', 'google',
  'markmonitor', 'csc corporate', 'instra', 'sav.com', 'spaceship',
  'name.com', 'hover', 'fastdomain', 'bluehost', 'wild west',
  '1&1', 'ionos', 'rebel.com', 'epik', 'mydomain', 'register.com',
  'key-systems', 'hexonet', 'internet.bs', 'uniregistry', 'danesco',
  'gname', 'alibabacloud', 'west.cn', '22.cn', 'ename', 'juming',
];

// 明确排除的国内注册商
const CN_REGISTRAR_HINTS = [
  // 平台/公司名
  'alibaba', 'aliyun', '万网', 'hichina', 'tencent', 'dnspod',
  'xin net', '新网', 'ename', '易名', '22.cn', '22net', 'juming', '聚名',
  'west.cn', '西部数码', 'bizcn', '35.com', 'now.cn', 'zzy.cn',
  'juyu', '聚域', 'gname', '广州名扬', 'july name', 'julyname',
  'sinoa', 'dns.com', 'xinnet', 'sanv', 'zhonghuan', '中环',
  'kuaibao', 'ename.net', 'iisp', 'todaynic', 'naduler', 'sinoiov',
  'innovative linkage', '新网互联', 'beijing guokeyun', 'guokeyun',
  'zhongkehuitong', 'net.cn', 'chinanet', 'cnnic',
  // 中国公司常见后缀特征
  'nawang', 'fly-digital', 'flydigital', 'hangzhou aim', 'aiming',
  'meicheng', 'mingyang', 'huaxin', 'tiantang', 'ai ming', 'anycast',
  'shenzhen', 'xiamen', 'chengdu', 'hangzhou', 'guangzhou',
  'nanjing', 'wuhan', 'tianjin', 'chongqing', 'suzhou',
  'shanghai', 'beijing', 'zhejiang', 'jiangsu', 'guangdong',
  'fujian', 'shandong', 'henan', 'hunan', 'hubei', 'sichuan',
  'china telecom', 'china unicom', 'china mobile',
];

const WX_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49(0x1800312c) NetType/WIFI Language/zh_CN';

const BLOCK_KEYWORDS = [
  '已停止访问该网页',
  '网页包含',
  '长按网址复制后使用浏览器访问',
  '域名已过期',
  '该网页无法访问',
  '已屏蔽',
  '访问被拦截',
];

function cacheGet(domain, kind) {
  const k = kind + ':' + domain;
  const v = cache.get(k);
  if (!v) return null;
  if (Date.now() - v.t > TTL) { cache.delete(k); return null; }
  return v.v;
}

function cacheSet(domain, kind, value) {
  cache.set(kind + ':' + domain, { t: Date.now(), v: value });
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)),
  ]);
}

/** 微信拦截检测：用微信 UA 访问，看是否被拦 */
async function checkWeChat(domain) {
  const hit = cacheGet(domain, 'wx');
  if (hit) return hit;
  let result = { ok: null, reason: '未检测' };
  try {
    const res = await withTimeout(
      fetch(`https://${domain}/`, {
        method: 'GET',
        headers: { 'User-Agent': WX_UA, Accept: 'text/html,*/*' },
        redirect: 'follow',
      }),
      8000
    );
    const finalUrl = res.url || '';
    if (/weixin110|weixin\.qq\.com\/cgi-bin\/readtemplate|security\.weixin/i.test(finalUrl)) {
      result = { ok: false, reason: '微信拦截（跳转安全页）' };
    } else {
      const text = (await withTimeout(res.text(), 6000)).slice(0, 20000);
      const bad = BLOCK_KEYWORDS.find((k) => text.includes(k));
      result = bad ? { ok: false, reason: '微信拦截：' + bad } : { ok: true, reason: '未拦截' };
    }
  } catch (e) {
    // 访问不了可能是没建站，不等于被微信拦
    result = { ok: true, reason: '无法访问（按未拦截处理）' };
  }
  cacheSet(domain, 'wx', result);
  return result;
}

/** 注册商检测：RDAP 查 .com 注册商 */
async function checkRegistrar(domain) {
  const hit = cacheGet(domain, 'registrar');
  if (hit) return hit;
  let result = { ok: null, registrar: '', reason: '查询失败' };
  try {
    const res = await withTimeout(
      fetch(`https://rdap.verisign.com/com/v1/domain/${encodeURIComponent(domain)}`, {
        headers: { Accept: 'application/rdap+json' },
      }),
      8000
    );
    if (res.ok) {
      const j = await res.json();
      const ents = j.entities || [];
      const reg = ents.find((e) => (e.roles || []).includes('registrar'));
      const name =
        (reg && reg.vcardArray && reg.vcardArray[1] && (reg.vcardArray[1].find((x) => x[0] === 'fn') || [])[3]) || '';
      const lower = String(name).toLowerCase();
      let isCn = CN_REGISTRAR_HINTS.some((k) => lower.includes(k));

      // RDAP 的 adr 字段里可能有国家代码，CN 直接判定
      try {
        const vcard = reg && reg.vcardArray && reg.vcardArray[1];
        if (Array.isArray(vcard)) {
          const adr = vcard.find((x) => x[0] === 'adr');
          const parts = adr && Array.isArray(adr[3]) ? adr[3] : [];
          const country = String(parts[parts.length - 1] || '').trim();
          if (/^(cn|chn|china|中国)$/i.test(country)) isCn = true;
        }
      } catch (_) {}
      const isIntl = INTL_REGISTRAR_HINTS.some((k) => lower.includes(k));
      result = {
        ok: !isCn && Boolean(name),
        registrar: name || '(空)',
        reason: isCn
          ? '国内注册商：' + name
          : isIntl
            ? '国际注册商：' + name
            : '境外注册商：' + (name || '空'),
      };
    } else {
      result = { ok: false, reason: 'RDAP 返回 ' + res.status };
    }
  } catch (e) {
    result = { ok: null, reason: 'RDAP 失败：' + e.message };
  }
  cacheSet(domain, 'registrar', result);
  return result;
}

/** 是否被墙：对比国内/境外 DNS 解析结果 */
async function checkDns(domain) {
  const hit = cacheGet(domain, 'dns');
  if (hit) return hit;

  const cnResolver = new Resolver();
  cnResolver.setServers(['223.5.5.5', '119.29.29.29', '114.114.114.114']);
  const intlResolver = new Resolver();
  intlResolver.setServers(['8.8.8.8', '1.1.1.1']);

  let cnIps = [];
  let intlIps = [];
  try {
    cnIps = await withTimeout(cnResolver.resolve4(domain), 4000);
  } catch (_) {}
  try {
    intlIps = await withTimeout(intlResolver.resolve4(domain), 4000);
  } catch (_) {}

  let result;
  if (cnIps.length && intlIps.length) {
    // 两边都能解析，比对 IP 集合
    const same = cnIps.some((ip) => intlIps.includes(ip));
    result = same
      ? { ok: true, ips: cnIps, reason: '国内外解析一致 ' + cnIps[0] }
      : { ok: true, ips: cnIps, reason: '国内外 CDN 不同（正常）' };
  } else if (cnIps.length && !intlIps.length) {
    result = { ok: false, ips: cnIps, reason: '仅国内可解析，疑似被墙/污染' };
  } else if (!cnIps.length && intlIps.length) {
    result = { ok: false, ips: intlIps, reason: '国内解析失败，疑似被墙' };
  } else {
    result = { ok: false, ips: [], reason: '无 A 记录（未建站）' };
  }
  cacheSet(domain, 'dns', result);
  return result;
}

/** 并发检测多个域名 */
async function checkMany(domains, concurrency = 6) {
  const out = new Map();
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, domains.length) }, async () => {
    while (idx < domains.length) {
      const d = domains[idx];
      idx += 1;
      const [wx, reg, dns] = await Promise.all([
        checkWeChat(d),
        checkRegistrar(d),
        checkDns(d),
      ]);
      out.set(d, { wechat: wx, registrar: reg, dns });
    }
  });
  await Promise.all(workers);
  return out;
}

/** 只查注册商（RDAP 快，用于列表过滤） */
async function checkRegistrarMany(domains, concurrency = 15) {
  const out = new Map();
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, domains.length) }, async () => {
    while (idx < domains.length) {
      const d = domains[idx];
      idx += 1;
      try {
        out.set(d, await checkRegistrar(d));
      } catch (e) {
        out.set(d, { ok: null, registrar: '', reason: '查询失败：' + e.message });
      }
    }
  });
  await Promise.all(workers);
  return out;
}

module.exports = { checkWeChat, checkRegistrar, checkDns, checkMany, checkRegistrarMany, cache };
