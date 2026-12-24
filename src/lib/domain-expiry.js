'use strict';

const RDAP_ENDPOINTS = {
  com: (d) => 'https://rdap.verisign.com/com/v1/domain/' + encodeURIComponent(d),
  net: (d) => 'https://rdap.verisign.com/net/v1/domain/' + encodeURIComponent(d),
  cc: (d) => 'https://tld-rdap.verisign.com/cc/v1/domain/' + encodeURIComponent(d),
  top: (d) => 'https://rdap.zdnsgtld.com/top/domain/' + encodeURIComponent(d),
};

async function fetchRdap(url, fetchImpl, timeoutMs) {
  const fn = fetchImpl || global.fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 10000);
  try {
    const res = await fn(url, {
      headers: { Accept: 'application/rdap+json, application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, status: res.status };
    const json = await res.json();
    const events = Array.isArray(json && json.events) ? json.events : [];
    const exp = events.find((e) => e && /expir/i.test(String(e.eventAction || '')));
    if (exp && exp.eventDate) {
      const dt = new Date(exp.eventDate);
      if (!Number.isNaN(dt.getTime())) {
        return { ok: true, expiresAt: dt.toISOString(), source: url };
      }
    }
    return { ok: false, status: 200, error: 'no expiration event' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'rdap error' };
  } finally {
    clearTimeout(timer);
  }
}

async function lookupDomainExpiry(apex, { fetchImpl, timeoutMs } = {}) {
  const domain = String(apex || '').trim().toLowerCase().replace(/\.$/, '');
  if (!domain || !domain.includes('.')) return { ok: false, expiresAt: null, error: 'invalid domain' };
  const tld = domain.split('.').pop();
  const urls = [];
  if (RDAP_ENDPOINTS[tld]) urls.push(RDAP_ENDPOINTS[tld](domain));
  urls.push('https://rdap.org/domain/' + encodeURIComponent(domain));
  let lastErr = '';
  for (const url of urls) {
    const res = await fetchRdap(url, fetchImpl, timeoutMs);
    if (res.ok && res.expiresAt) return res;
    lastErr = res.error || ('HTTP ' + res.status);
  }
  return { ok: false, expiresAt: null, error: lastErr || 'lookup failed' };
}

module.exports = {
  lookupDomainExpiry,
};
