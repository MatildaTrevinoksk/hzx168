'use strict';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

function getSiteKey() {
  return String(process.env.TURNSTILE_SITEKEY || '').trim();
}

function getSecret() {
  return String(process.env.TURNSTILE_SECRET || '').trim();
}

function getAllowedHostnames() {
  return new Set(
    String(process.env.TURNSTILE_HOSTNAMES || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function getPublicConfig() {
  const siteKey = getSiteKey();
  return {
    enabled: true,
    provider: 'turnstile',
    siteKey,
    configured: Boolean(siteKey && getSecret()),
  };
}

async function verifyTurnstile(token, remoteIp = '', expectedAction = 'register') {
  const secret = getSecret();
  const allowedHosts = getAllowedHostnames();
  if (!secret || allowedHosts.size === 0) {
    return { ok: false, message: '服务端人机验证未配置，请联系管理员', errorCodes: ['server-not-configured'] };
  }
  if (typeof token !== 'string' || token.trim().length === 0 || token.length > 2048) {
    return { ok: false, message: '请先完成 Cloudflare 人机验证', errorCodes: ['missing-input-response'] };
  }

  const params = new URLSearchParams({
    secret,
    response: token.trim(),
  });
  if (remoteIp && typeof remoteIp === 'string') {
    params.set('remoteip', remoteIp.trim());
  }

  let data;
  try {
    const resp = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      throw new Error('siteverify HTTP ' + resp.status);
    }
    data = await resp.json();
  } catch (err) {
    console.error('[turnstile] siteverify error:', err && err.message ? err.message : err);
    return { ok: false, message: '人机验证服务暂不可用，请稍后重试', errorCodes: ['network-error'] };
  }

  const codes = Array.isArray(data && data['error-codes']) ? data['error-codes'] : [];
  if (!data || data.success !== true) {
    return { ok: false, message: '人机验证失败或已过期，请重新验证', errorCodes: codes };
  }
  if (expectedAction && data.action && data.action !== expectedAction) {
    return { ok: false, message: '人机验证场景不匹配，请刷新页面重试', errorCodes: ['action-mismatch'] };
  }
  const hostname = String(data.hostname || '').trim().toLowerCase();
  if (!hostname || !allowedHosts.has(hostname)) {
    return { ok: false, message: '人机验证域名不匹配，请从官方域名访问', errorCodes: ['hostname-mismatch'] };
  }

  return { ok: true, hostname, action: data.action || '' };
}

module.exports = {
  getPublicConfig,
  verifyTurnstile,
};
