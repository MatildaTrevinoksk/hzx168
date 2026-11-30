'use strict';

/**
 * 用户余额（USDT / CNY 双币种）
 * 所有变更都写 balance_logs 流水，保证可追溯。
 */

const { pool } = require('../db/pool');

const CURRENCIES = ['USDT', 'CNY'];

function colOf(currency) {
  return currency === 'CNY' ? 'balance_cny' : 'balance_usdt';
}

async function getBalance(userId) {
  const r = await pool.query(
    'SELECT balance_usdt, balance_cny FROM users WHERE id = $1',
    [userId]
  );
  const row = r.rows[0];
  if (!row) return { usdt: 0, cny: 0 };
  return { usdt: Number(row.balance_usdt), cny: Number(row.balance_cny) };
}

/**
 * 加/减余额（amount 正数=加，负数=减），带事务与流水
 */
async function changeBalance(userId, { currency = 'USDT', amount, kind, refType = '', refId = null, remark = '' }) {
  if (!CURRENCIES.includes(currency)) throw new Error('币种不支持');
  const delta = Number(amount);
  if (!Number.isFinite(delta) || delta === 0) throw new Error('金额不合法');

  const col = colOf(currency);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query(`SELECT ${col} AS bal FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    if (!cur.rows[0]) throw new Error('用户不存在');
    const before = Number(cur.rows[0].bal);
    const after = Number((before + delta).toFixed(6));
    if (after < 0) throw new Error('余额不足');

    await client.query(`UPDATE users SET ${col} = $1, updated_at = now() WHERE id = $2`, [after, userId]);
    const log = await client.query(
      `INSERT INTO balance_logs (user_id, kind, currency, amount, balance_after, ref_type, ref_id, remark)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [userId, kind || 'adjust', currency, delta, after, refType, refId, String(remark || '').slice(0, 500)]
    );
    await client.query('COMMIT');
    return { balance: after, log: log.rows[0] };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function listLogs(userId, { page = 1, pageSize = 20 } = {}) {
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const offset = (p - 1) * ps;
  const total = await pool.query('SELECT COUNT(*)::int AS n FROM balance_logs WHERE user_id = $1', [userId]);
  const rows = await pool.query(
    `SELECT * FROM balance_logs WHERE user_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
    [userId, ps, offset]
  );
  return { items: rows.rows, total: total.rows[0].n, page: p, pageSize: ps };
}

module.exports = { getBalance, changeBalance, listLogs, CURRENCIES };
