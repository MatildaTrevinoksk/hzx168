
'use strict';

const CF_API = 'https://api.cloudflare.com/client/v4';

function redact(text, secret) {
  let out = String(text == null ? '' : text);
  if (secret) out = out.split(String(secret)).join('[redacted]');
  return out.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
}

async function cfRequest({ token, path, method, body, fetchImpl }) {
  const fetchFn = fetchImpl || global.fetch;
  if (!token) {
    const err = new Error('未配置 Cloudflare API Token');
    err.status = 400;
    throw err;
  }
  let res;
  try {
    res = await fetchFn(CF_API + path, {
      method: method || 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: body == null ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    const wrapped = new Error(redact((err && err.message) || err, token));
    wrapped.status = 502;
    throw wrapped;
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (_) {
    json = null;
  }
  if (!res.ok || !json || json.success === false) {
    const raw =
      (json && json.errors && json.errors[0] && (json.errors[0].message || json.errors[0].error)) ||
      String(text || '').slice(0, 200) ||
      'HTTP ' + res.status;
    const wrapped = new Error(redact(raw, token));
    wrapped.status = res.status || 502;
    throw wrapped;
  }
  return json;
}

async function listZones({ token, fetchImpl } = {}) {
  const zones = [];
  let page = 1;
  let totalPages = 1;
  while (page <= totalPages && page <= 20) {
    const data = await cfRequest({
      token,
      fetchImpl,
      path: '/zones?page=' + page + '&per_page=50',
    });
    const result = Array.isArray(data.result) ? data.result : [];
    for (const zone of result) {
      const name = String((zone && zone.name) || '').trim().toLowerCase();
      if (!name) continue;
      const status = String((zone && zone.status) || '');
      if (status === 'deleted' || status === 'moved') continue;
      zones.push({ id: String((zone && zone.id) || ''), name, status });
    }
    const info = data.result_info || {};
    totalPages = Math.max(1, Number(info.total_pages) || 1);
    page += 1;
  }
  return zones;
}

function sameName(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

/**
 * Point one hostname at the visitor server with Cloudflare proxy OFF.
 * An existing A record for the same name is updated, and proxied is forced false.
 */
async function upsertAddressRecord({ token, zoneId, name, content, fetchImpl } = {}) {
  const listed = await cfRequest({
    token,
    fetchImpl,
    path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records?type=A&name=' + encodeURIComponent(name),
  });
  const found = (listed.result || []).find((row) => row && row.type === 'A' && sameName(row.name, name));
  const payload = {
    type: 'A',
    name,
    content,
    proxied: false,
    ttl: 120,
    comment: 'hzx-domain-pool',
  };
  if (found) {
    const prev = {
      content: String(found.content || ''),
      proxied: !!found.proxied,
      ttl: Number(found.ttl) || 1,
    };
    if (prev.content === content && found.proxied === false) {
      return { id: String(found.id), created: false, changed: false, prev };
    }
    const updated = await cfRequest({
      token,
      fetchImpl,
      method: 'PATCH',
      path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records/' + encodeURIComponent(found.id),
      body: payload,
    });
    return {
      id: String((updated.result && updated.result.id) || found.id),
      created: false,
      changed: true,
      prev,
    };
  }
  const created = await cfRequest({
    token,
    fetchImpl,
    method: 'POST',
    path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records',
    body: payload,
  });
  return {
    id: String(created.result && created.result.id),
    created: true,
    changed: true,
    prev: null,
  };
}

async function upsertTxtRecord({ token, zoneId, name, content, fetchImpl } = {}) {
  const listed = await cfRequest({
    token,
    fetchImpl,
    path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records?type=TXT&name=' + encodeURIComponent(name),
  });
  const found = (listed.result || []).find((row) => row && row.type === 'TXT' && sameName(row.name, name));
  const payload = {
    type: 'TXT',
    name,
    content: String(content || ''),
    proxied: false,
    ttl: 120,
    comment: 'hzx-domain-pool-acme',
  };
  if (found) {
    const updated = await cfRequest({
      token,
      fetchImpl,
      method: 'PATCH',
      path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records/' + encodeURIComponent(found.id),
      body: payload,
    });
    return { id: String((updated.result && updated.result.id) || found.id), created: false };
  }
  const created = await cfRequest({
    token,
    fetchImpl,
    method: 'POST',
    path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records',
    body: payload,
  });
  return { id: String(created.result && created.result.id), created: true };
}

async function deleteRecord({ token, zoneId, recordId, fetchImpl } = {}) {
  try {
    await cfRequest({
      token,
      fetchImpl,
      method: 'DELETE',
      path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records/' + encodeURIComponent(recordId),
    });
    return { action: 'deleted' };
  } catch (err) {
    if (err && (err.status === 404 || /not found|could not be found|does not exist/i.test(err.message || ''))) {
      return { action: 'missing' };
    }
    throw err;
  }
}

async function restoreRecord({ token, zoneId, recordId, prev, fetchImpl } = {}) {
  const proxied = !!(prev && prev.proxied);
  await cfRequest({
    token,
    fetchImpl,
    method: 'PATCH',
    path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records/' + encodeURIComponent(recordId),
    body: {
      type: 'A',
      content: prev && prev.content,
      proxied,
      ttl: proxied ? 1 : (prev && prev.ttl) || 120,
    },
  });
  return { action: 'restored' };
}

async function applyCleanup({ token, zoneId, plan, recordId, prev, fetchImpl } = {}) {
  if (!recordId || !plan || plan === 'leave') return { action: 'left' };
  if (plan === 'delete') return deleteRecord({ token, zoneId, recordId, fetchImpl });
  if (plan === 'restore') return restoreRecord({ token, zoneId, recordId, prev, fetchImpl });
  return { action: 'left' };
}


async function deleteAddressRecordsByName({ token, zoneId, name, fetchImpl } = {}) {
  if (!zoneId || !name) return { deleted: 0 };
  const listed = await cfRequest({
    token,
    fetchImpl,
    path: '/zones/' + encodeURIComponent(zoneId) + '/dns_records?type=A&name=' + encodeURIComponent(name),
  });
  const matches = (listed.result || []).filter((row) => row && row.type === 'A' && sameName(row.name, name));
  let deleted = 0;
  for (const row of matches) {
    const res = await deleteRecord({ token, zoneId, recordId: String(row.id), fetchImpl });
    if (res.action === 'deleted') deleted += 1;
  }
  return { deleted };
}

module.exports = {
  deleteAddressRecordsByName,
  CF_API,
  redact,
  listZones,
  upsertAddressRecord,
  upsertTxtRecord,
  deleteRecord,
  restoreRecord,
  applyCleanup,
};

