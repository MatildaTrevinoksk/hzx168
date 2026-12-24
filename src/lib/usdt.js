'use strict';

/**
 * USDT（TRC20）充值与套餐自动开通。
 *
 * 流程：
 *   1. 用户创建订单 → 得到固定收款地址 + 唯一应付金额（2666.xxxx，4位非零尾数，与所有待付单不冲突）
 *   2. 后台定时监控该地址的链上已确认 TRC20-USDT 转入（TronGrid）
 *   3. 匹配到转入地址一致、USDT 合约一致、转账时间晚于下单时间且金额精确匹配的交易 → 幂等入账并自动开通月付套餐
 *   4. 用户也可提交 txid 手动触发链上校验认领
 */

const crypto = require('crypto');
const { pool } = require('../db/pool');
const balance = require('./balance');
const plan = require('./plan');

const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'; // TRC20 USDT
const DEFAULT_USDT_ADDRESS = 'TCGpFT7w6ukjShEg9T5aVPNnVdDM6WKyNu';
const TRON_API = process.env.TRON_API_BASE || 'https://api.trongrid.io';

const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const monitorState = {
  running: false,
  address: DEFAULT_USDT_ADDRESS,
  intervalMs: 25000,
  idleIntervalMs: 300000,
  lastCheckAt: null,
  lastSuccessAt: null,
  lastError: '',
  lastTransferCount: 0,
  lastMatchedCount: 0,
  totalMatched: 0,
  lastPendingCount: 0,
};

let monitorTimer = null;
let autoMatchRunning = null;
let lastManualMatchAt = 0;
let onOrderPaidCallback = null;
const incomingCache = new Map(); // address -> { at: number, data: Array }
const INCOMING_CACHE_TTL_MS = 10000;
const INCOMING_STALE_FALLBACK_MS = 60000;
function setOnOrderPaid(fn) { onOrderPaidCallback = typeof fn === 'function' ? fn : null; }

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Base58Check 校验 TRON 地址 */
function isValidTronAddress(addr) {
  try {
    const s = String(addr || '').trim();
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s)) return false;
    let num = 0n;
    for (const ch of s) {
      const idx = ALPH.indexOf(ch);
      if (idx < 0) return false;
      num = num * 58n + BigInt(idx);
    }
    let hex = num.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    let raw = Buffer.from(hex, 'hex');
    let lead = 0;
    for (const ch of s) { if (ch === '1') lead += 1; else break; }
    if (lead) raw = Buffer.concat([Buffer.alloc(lead), raw]);
    if (raw.length !== 25 || raw[0] !== 0x41) return false;
    const payload = raw.slice(0, 21);
    const check = raw.slice(21);
    const h = crypto.createHash('sha256').update(
      crypto.createHash('sha256').update(payload).digest()
    ).digest();
    return check.equals(h.slice(0, 4));
  } catch (_) {
    return false;
  }
}

async function getSettings() {
  const r = await pool.query('SELECT key, value FROM app_settings');
  const m = {};
  for (const row of r.rows) m[row.key] = row.value;
  return {
    address: m.usdt_address || DEFAULT_USDT_ADDRESS,
    network: m.usdt_network || 'TRC20',
    currency: m.usdt_currency || 'USDT',
    rate: Number(m.usdt_rate || 1),
    verified: m.usdt_address_verified || 'confirmed',
    serverIp: m.server_ip || '',
  };
}

async function setSetting(key, value) {
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, String(value ?? '')]
  );
}

function genOrderNo(prefix = 'P') {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix}${ymd}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/** 生成 4 位不以 0 结尾的尾数（如 2666.0347），避免与当前有效待付订单金额冲突 */
async function uniqueAmountWithTail(base, address) {
  const b = Math.max(1, Number(base) || 0);
  const activeRes = await pool.query(
    `SELECT amount FROM usdt_orders
      WHERE status = 'pending'
        AND address = $1
        AND (expires_at IS NULL OR expires_at > NOW())`,
    [address]
  );
  const used = new Set(activeRes.rows.map((r) => Number(r.amount).toFixed(4)));
  for (let i = 0; i < 80; i += 1) {
    let tailInt = crypto.randomInt(11, 9999);
    if (tailInt % 10 === 0) tailInt += 1;
    const candidate = Number((b + tailInt / 10000).toFixed(4));
    const key = candidate.toFixed(4);
    if (!used.has(key)) return candidate;
  }
  const fallback = Number((b + crypto.randomInt(1001, 9999) / 1e6).toFixed(6));
  return fallback;
}

function amountWithTail(base) {
  const b = Math.max(1, Number(base) || 0);
  let tailInt = crypto.randomInt(11, 9999);
  if (tailInt % 10 === 0) tailInt += 1;
  return Number((b + tailInt / 10000).toFixed(4));
}

async function expireOverdueOrders() {
  await pool.query(
    `UPDATE usdt_orders
        SET status = 'expired'
      WHERE status = 'pending'
        AND expires_at IS NOT NULL
        AND expires_at < NOW()`
  );
}

/** 创建或复用当前有效的套餐支付订单（2666 USDT/月） */
async function createPlanOrder(userId, months = 1, { forceNew = false, minutes = 60 } = {}) {
  const s = await getSettings();
  if (!s.address || !isValidTronAddress(s.address)) {
    throw new Error('收款地址未配置或无效');
  }
  const m = Math.max(1, Math.min(12, Math.floor(Number(months) || 1)));
  await expireOverdueOrders();

  if (!forceNew) {
    const existing = await pool.query(
      `SELECT * FROM usdt_orders
        WHERE user_id = $1
          AND status = 'pending'
          AND order_type = 'plan_pro'
          AND plan_months = $2
          AND address = $3
          AND (expires_at IS NULL OR expires_at > NOW() + INTERVAL '5 minutes')
        ORDER BY id DESC
        LIMIT 1`,
      [userId, m, s.address]
    );
    if (existing.rows[0]) return existing.rows[0];
  } else {
    await pool.query(
      `UPDATE usdt_orders
          SET status = 'expired'
        WHERE user_id = $1
          AND status = 'pending'
          AND order_type = 'plan_pro'`,
      [userId]
    );
  }

  const base = plan.PRO_PRICE_USDT * m;
  const amount = await uniqueAmountWithTail(base, s.address);

  const r = await pool.query(
    `INSERT INTO usdt_orders (order_no, user_id, amount, address, network, status, order_type, plan_code, plan_months, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', 'plan_pro', $6, $7, now() + ($8 || ' minutes')::interval)
     RETURNING *`,
    [genOrderNo('P'), userId, amount, s.address, s.network, plan.PLAN_PRO, m, String(minutes)]
  );
  return r.rows[0];
}

async function getActivePlanOrder(userId) {
  await expireOverdueOrders();
  const s = await getSettings();
  const r = await pool.query(
    `SELECT * FROM usdt_orders
      WHERE user_id = $1
        AND status = 'pending'
        AND order_type = 'plan_pro'
        AND address = $2
        AND (expires_at IS NULL OR expires_at > NOW())
      ORDER BY id DESC
      LIMIT 1`,
    [userId, s.address]
  );
  return r.rows[0] || null;
}

async function cancelOrder(userId, orderId) {
  const r = await pool.query(
    `UPDATE usdt_orders
        SET status = 'expired'
      WHERE id = $1 AND user_id = $2 AND status = 'pending'
      RETURNING *`,
    [orderId, userId]
  );
  return r.rows[0] || null;
}

/** 创建普通余额充值单 */
async function createRecharge(userId, amountUsdt, minutes = 60) {
  const s = await getSettings();
  if (!s.address) throw new Error('管理员还没配置收款地址');

  const base = Number(amountUsdt);
  if (!Number.isFinite(base) || base <= 0) throw new Error('金额不合法');
  const amount = await uniqueAmountWithTail(base, s.address);

  const r = await pool.query(
    `INSERT INTO usdt_orders (order_no, user_id, amount, address, network, status, order_type, plan_code, plan_months, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', 'recharge', '', 0, now() + ($6 || ' minutes')::interval)
     RETURNING *`,
    [genOrderNo('U'), userId, amount, s.address, s.network, String(minutes)]
  );
  return r.rows[0];
}

async function listUserOrders(userId, { page = 1, pageSize = 20 } = {}) {
  await expireOverdueOrders();
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const offset = (p - 1) * ps;
  const total = await pool.query('SELECT COUNT(*)::int AS n FROM usdt_orders WHERE user_id = $1', [userId]);
  const rows = await pool.query(
    'SELECT * FROM usdt_orders WHERE user_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3',
    [userId, ps, offset]
  );
  return { items: rows.rows, total: total.rows[0].n, page: p, pageSize: ps };
}

function tronHeaders() {
  const headers = { Accept: 'application/json' };
  if (process.env.TRONGRID_API_KEY) {
    headers['TRON-PRO-API-KEY'] = process.env.TRONGRID_API_KEY;
  }
  return headers;
}

/** 查链上某笔交易 */
async function fetchTx(txid) {
  const res = await fetch(`${TRON_API}/v1/transactions/${encodeURIComponent(txid)}`, {
    headers: tronHeaders(),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error('链上查询失败: HTTP ' + res.status);
  return await res.json();
}

/** 查地址最近的已确认 TRC20-USDT 转入（仅转入本地址），带短缓存与 429/瞬时网络重试 */
async function fetchIncoming(address, limit = 50, { bypassCache = false } = {}) {
  const now = Date.now();
  const cached = incomingCache.get(address);
  if (!bypassCache && cached && now - cached.at < INCOMING_CACHE_TTL_MS && limit <= cached.limit) {
    return cached.data;
  }

  const url = `${TRON_API}/v1/accounts/${encodeURIComponent(address)}/transactions/trc20?limit=${limit}&only_confirmed=true&only_to=true&contract_address=${USDT_CONTRACT}`;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: tronHeaders(),
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 429) {
        lastErr = new Error('链上 API 限流，稍后再试');
        if (attempt === 0) {
          const retryAfter = Number(res.headers.get('retry-after') || 0);
          const waitMs = retryAfter > 0 && retryAfter <= 3 ? retryAfter * 1000 : 1500;
          await sleepMs(waitMs);
          continue;
        }
        break;
      }
      if (!res.ok) {
        lastErr = new Error('链上查询失败: HTTP ' + res.status);
        if (attempt === 0 && res.status >= 500) {
          await sleepMs(1000);
          continue;
        }
        break;
      }
      const j = await res.json();
      const list = (j.data || [])
        .map((t) => ({
          txid: t.transaction_id,
          from: t.from,
          to: t.to,
          value: Number(t.value) / 1e6,
          decimals: t.token_info && t.token_info.decimals,
          symbol: t.token_info && t.token_info.symbol,
          time: Number(t.block_timestamp || 0),
          contract: t.token_info && t.token_info.address,
        }))
        .filter((t) => t.to === address && t.contract === USDT_CONTRACT && Number.isFinite(t.value) && t.value > 0);
      incomingCache.set(address, { at: Date.now(), limit, data: list });
      return list;
    } catch (err) {
      const code = err && err.cause && err.cause.code ? ` (${err.cause.code})` : '';
      lastErr = new Error((err && err.message ? err.message : '链上网络异常') + code);
      if (attempt === 0) {
        await sleepMs(1000);
        continue;
      }
    }
  }

  // 若遭遇限流或瞬时抖动但仍有 60 秒内缓存，平滑回退避免误报查询失败
  if (cached && Date.now() - cached.at < INCOMING_STALE_FALLBACK_MS) {
    return cached.data;
  }
  throw lastErr || new Error('链上查询失败');
}

/** 给订单入账（幂等，若为套餐订单则在同一事务内自动开通套餐） */
async function creditOrder(order, { txid, fromAddr, received }) {
  const client = await pool.connect();
  let isPlanOrder = false;
  let already = false;
  let updatedOrder = null;
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM usdt_orders WHERE id = $1 FOR UPDATE', [order.id]);
    const o = cur.rows[0];
    if (!o) throw new Error('订单不存在');
    if (o.status === 'paid') {
      already = true;
      updatedOrder = o;
      await client.query('COMMIT');
      return { already: true, order: o };
    }

    if (txid) {
      const dup = await client.query('SELECT id FROM usdt_orders WHERE txid = $1 AND id <> $2', [txid, o.id]);
      if (dup.rows.length) throw new Error('这笔交易已被其他订单使用');
    }

    const upd = await client.query(
      `UPDATE usdt_orders
          SET status = 'paid', txid = $1, from_addr = $2, received = $3, paid_at = now()
        WHERE id = $4
        RETURNING *`,
      [txid, fromAddr || '', received, o.id]
    );
    updatedOrder = upd.rows[0];

    isPlanOrder = o.order_type === 'plan_pro';
    if (isPlanOrder) {
      await plan.activateProPlan(o.user_id, Math.max(1, Number(o.plan_months) || 1), client);
    }

    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  let newBalance = null;
  if (!already && !isPlanOrder) {
    const ch = await balance.changeBalance(order.user_id, {
      currency: 'USDT',
      amount: Number(received),
      kind: 'recharge',
      refType: 'usdt_order',
      refId: order.id,
      remark: `USDT 充值 ${txid ? txid.slice(0, 12) + '…' : ''}`,
    });
    newBalance = ch.balance;
  }

  if (!already && onOrderPaidCallback) {
    Promise.resolve(onOrderPaidCallback({ order: updatedOrder, received, isPlanOrder, newBalance })).catch((err) => {
      console.error('[usdt] onOrderPaid callback error:', err && err.message ? err.message : err);
    });
  }

  return { already, order: updatedOrder, newBalance };
}

/** 用户提交 txid 认领 */
async function claimByTxid(userId, orderId, txid) {
  const cleanTxid = String(txid || '').trim();
  if (!/^[a-fA-F0-9]{64}$/.test(cleanTxid)) {
    throw new Error('交易哈希 (TxID) 格式不正确，应为 64 位十六进制字符');
  }
  const r = await pool.query('SELECT * FROM usdt_orders WHERE id = $1 AND user_id = $2', [orderId, userId]);
  const order = r.rows[0];
  if (!order) throw new Error('订单不存在');
  if (order.status === 'paid') return { already: true, order };

  const dup = await pool.query('SELECT id FROM usdt_orders WHERE txid = $1 AND id <> $2', [cleanTxid, orderId]);
  if (dup.rows.length) throw new Error('这笔交易已被其他订单使用');

  const incoming = await fetchIncoming(order.address, 50);
  const hit = incoming.find((x) => x.txid.toLowerCase() === cleanTxid.toLowerCase());
  if (!hit) throw new Error('链上还没查到这笔已确认的 USDT 转入（可能未确认，请 1 分钟后再试）');
  if (hit.to !== order.address) throw new Error('收款地址不匹配');
  if (hit.contract !== USDT_CONTRACT) throw new Error('不是 TRC20 USDT 转账');
  const orderCreatedMs = new Date(order.created_at).getTime();
  if (hit.time && Number.isFinite(orderCreatedMs) && hit.time < orderCreatedMs - 120000) {
    throw new Error('该笔转账时间早于订单创建时间，无法用于本订单');
  }
  if (hit.value + 1e-6 < Number(order.amount)) {
    throw new Error(`到账金额不足：应付 ${order.amount} USDT，实收 ${hit.value} USDT`);
  }

  return await creditOrder(order, { txid: hit.txid, fromAddr: hit.from, received: hit.value });
}

/** 自动匹配：拉地址最近已确认转入，按唯一应付金额与时间窗口匹配待付款订单 */
async function autoMatch({ forceFetch = false } = {}) {
  if (autoMatchRunning) return autoMatchRunning;
  autoMatchRunning = (async () => {
    try {
      await expireOverdueOrders();
      const s = await getSettings();
      monitorState.address = s.address;
      monitorState.lastCheckAt = new Date().toISOString();
      if (!s.address || !isValidTronAddress(s.address)) {
        monitorState.lastError = '收款地址未配置';
        return { matched: 0, checked: 0, transfers: 0 };
      }

      const pending = await pool.query(
        `SELECT * FROM usdt_orders
          WHERE status = 'pending'
            AND address = $1
            AND (expires_at IS NULL OR expires_at > NOW())
          ORDER BY id ASC
          LIMIT 50`,
        [s.address]
      );
      monitorState.lastPendingCount = pending.rows.length;

      if (!pending.rows.length && !forceFetch) {
        return { matched: 0, checked: 0, transfers: monitorState.lastTransferCount };
      }

      const incoming = await fetchIncoming(s.address, 50);
      monitorState.lastSuccessAt = new Date().toISOString();
      monitorState.lastError = '';
      monitorState.lastTransferCount = incoming.length;

      if (!pending.rows.length) {
        monitorState.lastMatchedCount = 0;
        return { matched: 0, checked: 0, transfers: incoming.length };
      }

      const usedTx = new Set(
        (await pool.query("SELECT txid FROM usdt_orders WHERE txid <> ''")).rows.map((x) => x.txid)
      );

      let matched = 0;
      for (const order of pending.rows) {
        const want = Number(order.amount);
        const createdMs = new Date(order.created_at).getTime();
        const hit = incoming.find((t) => {
          if (usedTx.has(t.txid)) return false;
          if (t.to !== order.address) return false;
          if (t.contract !== USDT_CONTRACT) return false;
          if (t.time && Number.isFinite(createdMs) && t.time < createdMs - 120000) return false;
          return Math.abs(t.value - want) < 1e-6;
        });
        if (!hit) continue;
        const res = await creditOrder(order, { txid: hit.txid, fromAddr: hit.from, received: hit.value });
        if (!res.already) {
          usedTx.add(hit.txid);
          matched += 1;
          monitorState.totalMatched += 1;
          console.log(`[usdt-monitor] matched order=${order.order_no} user=${order.user_id} amount=${hit.value} txid=${hit.txid}`);
        }
      }
      monitorState.lastMatchedCount = matched;
      return { matched, checked: pending.rows.length, transfers: incoming.length };
    } catch (err) {
      monitorState.lastError = err && err.message ? err.message : String(err);
      console.error('[usdt-monitor]', monitorState.lastError);
      return { matched: 0, checked: 0, error: monitorState.lastError };
    } finally {
      autoMatchRunning = null;
    }
  })();
  return autoMatchRunning;
}

/** 用户手动触发查账（无待付款订单时跳过链上请求，避免浪费 TronGrid 公共额度；有待付款订单时共享进行中的轮询或 8 秒节流） */
async function triggerManualCheck({ userId = null } = {}) {
  await expireOverdueOrders();
  const s = await getSettings();
  const pendingRes = await pool.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE $2::int IS NULL OR user_id = $2::int)::int AS mine
       FROM usdt_orders
      WHERE status = 'pending'
        AND address = $1
        AND (expires_at IS NULL OR expires_at > NOW())`,
    [s.address, userId]
  );
  const totalPending = pendingRes.rows[0] ? pendingRes.rows[0].total : 0;
  const minePending = pendingRes.rows[0] ? pendingRes.rows[0].mine : 0;

  if (totalPending === 0) {
    return { matched: 0, checked: 0, pendingCount: 0, noPending: true, throttled: false, monitor: getMonitorStatus() };
  }

  // 若后台轮询或其它手动查询正在进行，直接复用同一个请求，不重复打 TronGrid
  if (autoMatchRunning) {
    const r = await autoMatchRunning;
    return { ...r, pendingCount: minePending, noPending: minePending === 0, throttled: false, monitor: getMonitorStatus() };
  }

  const now = Date.now();
  if (now - lastManualMatchAt < 8000) {
    return { matched: 0, checked: minePending, pendingCount: minePending, noPending: minePending === 0, throttled: true, monitor: getMonitorStatus() };
  }

  const r = await autoMatch({ forceFetch: true });
  if (!r || !r.error) {
    lastManualMatchAt = Date.now();
  }
  return { ...r, pendingCount: minePending, noPending: minePending === 0, throttled: false, monitor: getMonitorStatus() };
}

function getMonitorStatus() {
  return { ...monitorState };
}

/** 启动后台 USDT-TRC20 到账监控 */
function startUsdtMonitor() {
  if (monitorTimer) return;
  monitorState.running = true;
  let lastIdleHealthAt = 0;

  // 启动即做一次链上联通校验
  autoMatch({ forceFetch: true }).then((r) => {
    lastIdleHealthAt = Date.now();
    console.log(`[usdt-monitor] started address=${monitorState.address} transfers=${r.transfers || 0} matched=${r.matched || 0}${r.error ? ' err=' + r.error : ''}`);
  });

  monitorTimer = setInterval(async () => {
    const now = Date.now();
    const forceFetch = now - lastIdleHealthAt >= monitorState.idleIntervalMs;
    const r = await autoMatch({ forceFetch });
    if (forceFetch || (r && r.checked > 0)) {
      lastIdleHealthAt = now;
    }
  }, monitorState.intervalMs);
  if (monitorTimer.unref) monitorTimer.unref();
}

module.exports = {
  USDT_CONTRACT,
  DEFAULT_USDT_ADDRESS,
  isValidTronAddress,
  getSettings,
  setSetting,
  createPlanOrder,
  getActivePlanOrder,
  cancelOrder,
  createRecharge,
  listUserOrders,
  fetchIncoming,
  fetchTx,
  claimByTxid,
  autoMatch,
  triggerManualCheck,
  getMonitorStatus,
  startUsdtMonitor,
  amountWithTail,
  setOnOrderPaid,
};
