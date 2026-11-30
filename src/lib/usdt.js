'use strict';

/**
 * USDT（TRC20）充值。
 *
 * 流程：
 *   1. 用户创建充值单 → 得到收款地址 + 应付金额（金额带随机尾数，便于匹配）
 *   2. 用户从钱包转账后，填 txid（或后台轮询自动匹配）
 *   3. 系统查 TronGrid 验证该 txid → 金额/地址/合约都对得上 → 入账
 *
 * 订单号不做链上备注（TRC20 转账没有 memo 字段），靠金额尾数 + txid 双重识别。
 */

const crypto = require('crypto');
const { pool } = require('../db/pool');
const balance = require('./balance');

const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'; // TRC20 USDT
const TRON_API = 'https://api.trongrid.io';

const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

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
    address: m.usdt_address || '',
    network: m.usdt_network || 'TRC20',
    currency: m.usdt_currency || 'USDT',
    rate: Number(m.usdt_rate || 1),
    verified: m.usdt_address_verified || 'unconfirmed',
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

function genOrderNo() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `U${ymd}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/** 生成带尾数的金额，便于链上匹配（如 100.003741） */
function amountWithTail(base) {
  const b = Math.max(1, Number(base) || 0);
  const tail = crypto.randomInt(1000, 9999) / 1e6;
  return Number((b + tail).toFixed(6));
}

/** 创建充值单 */
async function createRecharge(userId, amountUsdt, minutes = 30) {
  const s = await getSettings();
  if (!s.address) throw new Error('管理员还没配置收款地址');

  const base = Number(amountUsdt);
  if (!Number.isFinite(base) || base <= 0) throw new Error('金额不合法');
  const amount = amountWithTail(base);

  const r = await pool.query(
    `INSERT INTO usdt_orders (order_no, user_id, amount, address, network, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', now() + ($6 || ' minutes')::interval)
     RETURNING *`,
    [genOrderNo(), userId, amount, s.address, s.network, String(minutes)]
  );
  return r.rows[0];
}

async function listUserOrders(userId, { page = 1, pageSize = 20 } = {}) {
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

/** 查链上某笔交易 */
async function fetchTx(txid) {
  const res = await fetch(`${TRON_API}/v1/transactions/${encodeURIComponent(txid)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error('链上查询失败: HTTP ' + res.status);
  return await res.json();
}

/** 查地址最近的 TRC20 转入 */
async function fetchIncoming(address, limit = 30) {
  const url = `${TRON_API}/v1/accounts/${encodeURIComponent(address)}/transactions/trc20?limit=${limit}&only_confirmed=true&contract_address=${USDT_CONTRACT}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 429) throw new Error('链上 API 限流，稍后再试');
  if (!res.ok) throw new Error('链上查询失败: HTTP ' + res.status);
  const j = await res.json();
  return (j.data || []).map((t) => ({
    txid: t.transaction_id,
    from: t.from,
    to: t.to,
    value: Number(t.value) / 1e6,
    decimals: t.token_info && t.token_info.decimals,
    symbol: t.token_info && t.token_info.symbol,
    time: t.block_timestamp,
    contract: t.token_info && t.token_info.address,
  }));
}

/** 给订单入账（幂等） */
async function creditOrder(order, { txid, fromAddr, received }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM usdt_orders WHERE id = $1 FOR UPDATE', [order.id]);
    const o = cur.rows[0];
    if (!o) throw new Error('订单不存在');
    if (o.status === 'paid') {
      await client.query('COMMIT');
      return { already: true, order: o };
    }

    await client.query(
      `UPDATE usdt_orders SET status = 'paid', txid = $1, from_addr = $2, received = $3, paid_at = now()
       WHERE id = $4`,
      [txid, fromAddr || '', received, o.id]
    );
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  // 入账（余额表内部自己开事务）
  await balance.changeBalance(order.user_id, {
    currency: 'USDT',
    amount: Number(received),
    kind: 'recharge',
    refType: 'usdt_order',
    refId: order.id,
    remark: `USDT 充值 ${txid ? txid.slice(0, 12) + '…' : ''}`,
  });

  const n = await pool.query('SELECT * FROM usdt_orders WHERE id = $1', [order.id]);
  return { already: false, order: n.rows[0] };
}

/** 用户提交 txid 认领 */
async function claimByTxid(userId, orderId, txid) {
  const s = await getSettings();
  const r = await pool.query('SELECT * FROM usdt_orders WHERE id = $1 AND user_id = $2', [orderId, userId]);
  const order = r.rows[0];
  if (!order) throw new Error('订单不存在');
  if (order.status === 'paid') throw new Error('该订单已到账');

  // 校验 txid 没被别的订单用过
  const dup = await pool.query('SELECT id FROM usdt_orders WHERE txid = $1 AND id <> $2', [txid, orderId]);
  if (dup.rows.length) throw new Error('这笔交易已被其他订单使用');

  const incoming = await fetchIncoming(order.address, 50);
  const hit = incoming.find((x) => x.txid === txid);
  if (!hit) throw new Error('链上还没查到这笔转入（可能未确认，稍后再试）');
  if (hit.to !== order.address) throw new Error('收款地址不匹配');
  if (hit.contract && hit.contract !== USDT_CONTRACT) throw new Error('不是 USDT 转账');
  if (hit.value + 1e-9 < Number(order.amount)) {
    throw new Error(`到账金额不足：应付 ${order.amount}，实收 ${hit.value}`);
  }

  return await creditOrder(order, { txid: hit.txid, fromAddr: hit.from, received: hit.value });
}

/** 自动匹配：拉地址最近转入，按金额匹配待付款订单 */
async function autoMatch() {
  const s = await getSettings();
  if (!s.address) return { matched: 0, checked: 0 };

  const pending = await pool.query(
    `SELECT * FROM usdt_orders WHERE status = 'pending' AND address = $1 ORDER BY id ASC LIMIT 50`,
    [s.address]
  );
  if (!pending.rows.length) return { matched: 0, checked: 0 };

  const incoming = await fetchIncoming(s.address, 50);
  const usedTx = new Set(
    (await pool.query("SELECT txid FROM usdt_orders WHERE txid <> ''")).rows.map((x) => x.txid)
  );

  let matched = 0;
  for (const order of pending.rows) {
    const want = Number(order.amount);
    const hit = incoming.find((t) => {
      if (usedTx.has(t.txid)) return false;
      if (t.contract && t.contract !== USDT_CONTRACT) return false;
      return Math.abs(t.value - want) < 1e-6;
    });
    if (!hit) continue;
    await creditOrder(order, { txid: hit.txid, fromAddr: hit.from, received: hit.value });
    usedTx.add(hit.txid);
    matched += 1;
  }
  return { matched, checked: pending.rows.length };
}

module.exports = {
  USDT_CONTRACT,
  isValidTronAddress,
  getSettings,
  setSetting,
  createRecharge,
  listUserOrders,
  fetchIncoming,
  fetchTx,
  claimByTxid,
  autoMatch,
  amountWithTail,
};
